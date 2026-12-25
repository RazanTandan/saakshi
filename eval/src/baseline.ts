/**
 * The conventional baseline (04_SCOPE §4): what typical cooperative software looks like. One
 * database holds balances, transactions, withdrawal requests, approvals, users and an audit log;
 * the application enforces roles and the same withdrawal tiers as Saakshi's default policy. There
 * is no log, no signatures and no outside party. An administrator has SQL access to everything.
 *
 * It is deliberately a fair baseline, not a straw man: deposits carry idempotency keys, nobody
 * approves their own request, approvals must come from distinct people with the required roles,
 * and an auditor can run two consistency checks (balances against transactions, and the audit
 * log against transactions). What it lacks is anything the database's administrator cannot edit.
 *
 * Not modelled (Saakshi has them, typical systems do not): time-locks and outside vetoes.
 */
import { PGlite } from "@electric-sql/pglite";
import { DEFAULT_POLICY, type Role } from "@saakshi/shared";

export type BaselineRole = "TELLER" | "MANAGER" | "BOARD";

export class AppError extends Error {
  readonly code: string;
  constructor(code: string, message = code) {
    super(message);
    this.code = code;
    this.name = "AppError";
  }
}

interface Tier {
  maxPaisa: bigint | null;
  require: { role: Role; count: number }[];
}

const TIERS: Tier[] = DEFAULT_POLICY.withdrawalTiers.map((t) => ({
  maxPaisa: t.maxPaisa === null ? null : BigInt(t.maxPaisa),
  require: t.require.map((r) => ({ role: r.role, count: r.count })),
}));

/** The policy tier for an amount: the first whose maximum covers it. */
export function tierFor(amount: bigint): Tier {
  const t = TIERS.find((x) => x.maxPaisa === null || amount <= x.maxPaisa);
  if (t === undefined) throw new Error("policy has no open-ended tier");
  return t;
}

const SCHEMA = `
create table users (
  id text primary key,
  role text not null check (role in ('TELLER', 'MANAGER', 'BOARD')),
  active boolean not null default true
);
create table accounts (
  ref text primary key,
  balance_paisa bigint not null default 0 check (balance_paisa >= 0),
  opened_at timestamptz not null
);
create table transactions (
  id bigserial primary key,
  account_ref text not null references accounts(ref),
  kind text not null check (kind in ('DEPOSIT', 'WITHDRAWAL')),
  amount_paisa bigint not null check (amount_paisa > 0),
  actor text not null references users(id),
  request_key text unique,
  created_at timestamptz not null
);
create table withdrawal_requests (
  id bigserial primary key,
  account_ref text not null references accounts(ref),
  amount_paisa bigint not null,
  requested_by text not null references users(id),
  status text not null default 'OPEN',
  created_at timestamptz not null
);
create table approvals (
  request_id bigint not null references withdrawal_requests(id),
  user_id text not null references users(id),
  role text not null,
  created_at timestamptz not null,
  primary key (request_id, user_id)
);
create table audit_log (
  id bigserial primary key,
  at timestamptz not null,
  actor text not null,
  action text not null,
  detail jsonb not null
);
`;

export const STAFF: [string, BaselineRole][] = [
  ["teller1", "TELLER"],
  ["manager1", "MANAGER"],
  ["manager2", "MANAGER"],
  ["board1", "BOARD"],
  ["board2", "BOARD"],
];

let refCounter = 0;

export class ConventionalLedger {
  readonly pg: PGlite;
  /** The application's clock (ms). */
  nowMs: number;

  private constructor(pg: PGlite, nowMs: number) {
    this.pg = pg;
    this.nowMs = nowMs;
  }

  static async open(nowMs = Date.parse("2026-12-23T10:00:00.000Z")): Promise<ConventionalLedger> {
    const pg = new PGlite();
    await pg.exec(SCHEMA);
    for (const [id, role] of STAFF) await pg.query("insert into users values ($1, $2)", [id, role]);
    return new ConventionalLedger(pg, nowMs);
  }

  private get now(): Date {
    return new Date(this.nowMs);
  }

  private async user(id: string): Promise<{ id: string; role: BaselineRole }> {
    const r = await this.pg.query<{ id: string; role: BaselineRole }>(
      "select id, role from users where id = $1 and active",
      [id],
    );
    const u = r.rows[0];
    if (u === undefined) throw new AppError("unknown-user");
    return u;
  }

  private async audit(
    actor: string,
    action: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    await this.pg.query(
      "insert into audit_log (at, actor, action, detail) values ($1, $2, $3, $4)",
      [this.now, actor, action, JSON.stringify(detail)],
    );
  }

  async openAccount(actor: string, rupees: number): Promise<string> {
    const u = await this.user(actor);
    if (u.role === "TELLER") throw new AppError("forbidden", "a manager opens accounts");
    const ref = `acct-${String(++refCounter)}`;
    await this.pg.query("insert into accounts (ref, opened_at) values ($1, $2)", [ref, this.now]);
    await this.audit(actor, "ACCOUNT_OPEN", { ref });
    if (rupees > 0) await this.deposit("teller1", ref, BigInt(rupees) * 100n);
    return ref;
  }

  private async move(
    actor: string,
    ref: string,
    kind: "DEPOSIT" | "WITHDRAWAL",
    amount: bigint,
    requestKey: string | null,
  ): Promise<number> {
    if (amount <= 0n) throw new AppError("bad-amount");
    const delta = kind === "DEPOSIT" ? amount : -amount;
    try {
      return await this.pg.transaction(async (tx) => {
        const bal = await tx.query<{ balance_paisa: string }>(
          "update accounts set balance_paisa = balance_paisa + $1 where ref = $2 returning balance_paisa",
          [delta.toString(), ref],
        );
        if (bal.rows.length === 0) throw new AppError("unknown-account");
        const r = await tx.query<{ id: number }>(
          `insert into transactions (account_ref, kind, amount_paisa, actor, request_key, created_at)
           values ($1, $2, $3, $4, $5, $6) returning id`,
          [ref, kind, amount.toString(), actor, requestKey, this.now],
        );
        const id = Number(r.rows[0]?.id);
        await tx.query(
          "insert into audit_log (at, actor, action, detail) values ($1, $2, $3, $4)",
          [
            this.now,
            actor,
            kind,
            JSON.stringify({ txId: id, ref, amountPaisa: amount.toString() }),
          ],
        );
        return id;
      });
    } catch (e) {
      if (e instanceof AppError) throw e;
      const msg = String(e);
      if (msg.includes("request_key")) throw new AppError("duplicate-request");
      if (msg.includes("balance_paisa")) throw new AppError("insufficient-funds");
      throw e;
    }
  }

  /** A teller's counter deposit. `requestKey` makes a retried request idempotent. */
  async deposit(
    actor: string,
    ref: string,
    amount: bigint,
    requestKey: string | null = null,
  ): Promise<number> {
    const u = await this.user(actor);
    if (u.role !== "TELLER" && u.role !== "MANAGER") throw new AppError("forbidden");
    return this.move(actor, ref, "DEPOSIT", amount, requestKey);
  }

  /** A direct withdrawal: only within the first tier (no approvals). */
  async withdraw(
    actor: string,
    ref: string,
    amount: bigint,
    requestKey: string | null = null,
  ): Promise<number> {
    const u = await this.user(actor);
    if (u.role !== "TELLER" && u.role !== "MANAGER") throw new AppError("forbidden");
    if (tierFor(amount).require.length > 0) throw new AppError("needs-approval");
    return this.move(actor, ref, "WITHDRAWAL", amount, requestKey);
  }

  async requestWithdrawal(actor: string, ref: string, amount: bigint): Promise<number> {
    await this.user(actor);
    const r = await this.pg.query<{ id: number }>(
      `insert into withdrawal_requests (account_ref, amount_paisa, requested_by, created_at)
       values ($1, $2, $3, $4) returning id`,
      [ref, amount.toString(), actor, this.now],
    );
    const id = Number(r.rows[0]?.id);
    await this.audit(actor, "WITHDRAWAL_REQUEST", {
      requestId: id,
      ref,
      amountPaisa: amount.toString(),
    });
    return id;
  }

  private async request(
    id: number,
  ): Promise<{ ref: string; amount: bigint; by: string; status: string }> {
    const r = await this.pg.query<{
      account_ref: string;
      amount_paisa: string;
      requested_by: string;
      status: string;
    }>(
      "select account_ref, amount_paisa, requested_by, status from withdrawal_requests where id = $1",
      [id],
    );
    const row = r.rows[0];
    if (row === undefined) throw new AppError("unknown-request");
    return {
      ref: row.account_ref,
      amount: BigInt(row.amount_paisa),
      by: row.requested_by,
      status: row.status,
    };
  }

  private async approvalsOf(id: number): Promise<{ user_id: string; role: string }[]> {
    const r = await this.pg.query<{ user_id: string; role: string }>(
      "select user_id, role from approvals where request_id = $1",
      [id],
    );
    return r.rows;
  }

  async approve(actor: string, id: number): Promise<void> {
    const u = await this.user(actor);
    const req = await this.request(id);
    if (req.status !== "OPEN") throw new AppError("not-open");
    if (req.by === actor) throw new AppError("self-approval");
    const have = await this.approvalsOf(id);
    if (have.some((a) => a.user_id === actor)) throw new AppError("duplicate-approval");
    const need = tierFor(req.amount).require.find(
      (r) => r.role === u.role && have.filter((a) => a.role === r.role).length < r.count,
    );
    if (need === undefined) throw new AppError("role-not-required");
    await this.pg.query("insert into approvals values ($1, $2, $3, $4)", [
      id,
      actor,
      u.role,
      this.now,
    ]);
    await this.audit(actor, "APPROVE", { requestId: id });
  }

  async execute(actor: string, id: number): Promise<number> {
    await this.user(actor);
    const req = await this.request(id);
    if (req.status !== "OPEN") throw new AppError("not-open");
    const have = await this.approvalsOf(id);
    for (const r of tierFor(req.amount).require) {
      if (have.filter((a) => a.role === r.role).length < r.count)
        throw new AppError("insufficient-approvals");
    }
    const tx = await this.move(actor, req.ref, "WITHDRAWAL", req.amount, `request-${String(id)}`);
    await this.pg.query("update withdrawal_requests set status = 'EXECUTED' where id = $1", [id]);
    return tx;
  }

  async balance(ref: string): Promise<bigint | null> {
    const r = await this.pg.query<{ balance_paisa: string }>(
      "select balance_paisa from accounts where ref = $1",
      [ref],
    );
    const row = r.rows[0];
    return row === undefined ? null : BigInt(row.balance_paisa);
  }

  /** The member's statement: what the coop's own server says. */
  async statement(ref: string): Promise<{ kind: string; amount: bigint }[]> {
    const r = await this.pg.query<{ kind: string; amount_paisa: string }>(
      "select kind, amount_paisa from transactions where account_ref = $1 order by id",
      [ref],
    );
    return r.rows.map((x) => ({ kind: x.kind, amount: BigInt(x.amount_paisa) }));
  }

  // --- the auditor's checks ---------------------------------------------------

  /** Accounts whose stored balance differs from the sum of their transactions. */
  async reconcile(): Promise<string[]> {
    const r = await this.pg.query<{ ref: string }>(`
      select a.ref from accounts a
      left join transactions t on t.account_ref = a.ref
      group by a.ref, a.balance_paisa
      having a.balance_paisa <> coalesce(sum(case when t.kind = 'DEPOSIT' then t.amount_paisa else -t.amount_paisa end), 0)`);
    return r.rows.map((x) => x.ref);
  }

  /** Transactions with no matching audit row, or whose audit row records a different amount. */
  async auditMismatches(): Promise<number[]> {
    const r = await this.pg.query<{ id: string | number }>(`
      select t.id from transactions t
      left join audit_log l on l.action = t.kind and (l.detail->>'txId')::bigint = t.id
      where l.id is null or (l.detail->>'amountPaisa')::bigint <> t.amount_paisa
      union
      select (l.detail->>'txId')::bigint from audit_log l
      left join transactions t on t.id = (l.detail->>'txId')::bigint
      where l.action in ('DEPOSIT', 'WITHDRAWAL') and t.id is null`);
    return r.rows.map((x) => Number(x.id));
  }

  /** Withdrawals above the direct tier without the approvals their tier requires. */
  async unapprovedWithdrawals(): Promise<number[]> {
    const r = await this.pg.query<{
      id: string | number;
      amount_paisa: string;
      request_key: string | null;
    }>("select id, amount_paisa, request_key from transactions where kind = 'WITHDRAWAL'");
    const out: number[] = [];
    for (const t of r.rows) {
      const tier = tierFor(BigInt(t.amount_paisa));
      if (tier.require.length === 0) continue;
      const m = /^request-(\d+)$/.exec(t.request_key ?? "");
      const have = m === null ? [] : await this.approvalsOf(Number(m[1]));
      const ok = tier.require.every((q) => have.filter((a) => a.role === q.role).length >= q.count);
      if (!ok) out.push(Number(t.id));
    }
    return out;
  }

  /** Every check an auditor can run; empty when nothing looks wrong. */
  async auditorFindings(): Promise<string[]> {
    const out: string[] = [];
    for (const ref of await this.reconcile()) out.push(`balance mismatch on ${ref}`);
    for (const id of await this.auditMismatches())
      out.push(`audit log disagrees on tx ${String(id)}`);
    for (const id of await this.unapprovedWithdrawals())
      out.push(`withdrawal ${String(id)} lacks approvals`);
    return out;
  }

  async close(): Promise<void> {
    await this.pg.close();
  }
}
