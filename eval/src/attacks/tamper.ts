/**
 * E1–E6: an insider with the coop server's database (and, in Saakshi, the sequencer's secret key)
 * tries to change the record. In the baseline that is the whole system; in Saakshi the witnesses
 * keep their own copies and replay every entry through the rules.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Entry } from "@saakshi/shared";
import { signedEntry } from "@saakshi/witness/test-kit";
import { Forger, rewriteLog, sql, storedEntries } from "../forge.ts";
import { npr, P, WITNESS_IDS, type Lab } from "../lab.ts";
import type { ConventionalLedger } from "../baseline.ts";
import {
  accepted,
  attempt,
  auditorCheck,
  newAlerts,
  rs,
  said,
  withLab,
  withLedger,
  type Attack,
  type Outcome,
} from "./kit.ts";

const ADMIN = "insider with SQL access to the coop's database (Saakshi: also the sequencer key)";
const iso = (ms: number): string => new Date(ms).toISOString();
const body = (e: Entry): Record<string, unknown> => e.signed.body as Record<string, unknown>;
const withBody = (e: Entry, b: Record<string, unknown>): Entry => ({
  ...e,
  signed: { ...e.signed, body: b as Entry["signed"]["body"] },
});

/**
 * Is the record as the outside world sees it still the truth? Every witness's replayed balance,
 * and what a member's portal verifies, must equal `expected`.
 */
export async function recordIntact(
  lab: Lab,
  ref: string,
  expected: bigint,
  evidence: string[],
): Promise<boolean> {
  const held = WITNESS_IDS.map((id) => lab.balance(ref, id));
  const report = await lab.portal(ref, "regulator");
  const shown = report.view?.balance ?? null;
  evidence.push(
    `witnesses hold ${held.map((b) => rs(b)).join(" / ")}; member's portal: ${report.verdict}, ${rs(shown)}`,
  );
  return held.every((b) => b === expected) && report.verdict === "verified" && shown === expected;
}

async function alertsLine(
  lab: Lab,
  before: readonly string[],
  evidence: string[],
): Promise<boolean> {
  const alerts = await newAlerts(lab, before);
  evidence.push(alerts.length === 0 ? "no witness alerts" : `witness alerts: ${alerts.join(", ")}`);
  return alerts.length > 0;
}

/** Pushes a forged batch to every witness and records what each said. */
async function pushAll(
  lab: Lab,
  batch: ReturnType<Forger["batch"]>,
  what: string,
  evidence: string[],
): Promise<boolean> {
  const replies = await Forger.push(lab, WITNESS_IDS, batch);
  evidence.push(
    `${what}, sent straight to the witnesses: ${WITNESS_IDS.map((id) => `${id} ${said(replies[id] ?? { status: 0, body: {} })}`).join(", ")}`,
  );
  return WITNESS_IDS.some((id) => replies[id] !== undefined && accepted(replies[id]));
}

const lastDeposit = (entries: Entry[], ref: string): Entry => {
  const e = entries.findLast((x) => x.signed.kind === "DEPOSIT" && body(x)["accountRef"] === ref);
  if (e === undefined) throw new Error("no deposit to tamper with");
  return e;
};

async function baselineTxId(db: ConventionalLedger, ref: string, kind: string): Promise<number> {
  const r = await db.pg.query<{ id: number }>(
    "select id from transactions where account_ref = $1 and kind = $2 order by id desc limit 1",
    [ref, kind],
  );
  return Number(r.rows[0]?.id);
}

/** Restarts the sequencer and records the result; true if it refused the database. */
async function restart(lab: Lab, evidence: string[]): Promise<boolean> {
  const r = await lab.restartSequencer();
  evidence.push(
    r.ok
      ? "sequencer restarted on the edited database"
      : `sequencer refused to start: ${r.code} (${r.message})`,
  );
  return !r.ok;
}

const E1: Attack = {
  id: "E1",
  title: "Admin SQL UPDATE of a past entry (skim a member's deposit)",
  attacker: ADMIN,
  expected: {
    baseline: "Succeeds, undetected",
    saakshi: "Consistency check fails; witnesses keep the original; alert",
  },
  expect: {
    baseline: { prevented: false, detected: false },
    saakshi: { prevented: true, detected: true },
  },
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const amount = rng.rupees(20_000, 90_000);
      const ref = await db.openAccount("manager1", amount);
      const truth = BigInt(npr(amount));
      const skimmed = truth - BigInt(npr(rng.rupees(5_000, amount - 5_000)));
      const tx = await baselineTxId(db, ref, "DEPOSIT");
      const diff = (truth - skimmed).toString();
      await db.pg.query("update transactions set amount_paisa = $1 where id = $2", [
        skimmed.toString(),
        tx,
      ]);
      await db.pg.query("update accounts set balance_paisa = balance_paisa - $1 where ref = $2", [
        diff,
        ref,
      ]);
      await db.pg.query(
        "update audit_log set detail = jsonb_set(detail, '{amountPaisa}', to_jsonb($1::text)) where action = 'DEPOSIT' and (detail->>'txId')::bigint = $2",
        [skimmed.toString(), tx],
      );
      ev.push(
        `admin changed deposit ${String(tx)} from ${rs(truth)} to ${rs(skimmed)}, adjusted the balance and the audit log`,
      );
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return { prevented: shown === truth, detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const amount = rng.rupees(20_000, 90_000);
      const ref = await lab.openAccount("member", amount);
      const truth = BigInt(npr(amount));
      const skimmed = truth - BigInt(npr(rng.rupees(5_000, amount - 5_000)));
      const before = await lab.allAlerts();
      const stored = await storedEntries(lab);
      const target = lastDeposit(stored, ref);
      const naive = await attempt(() =>
        sql(lab, "update log_entries set entry_jcs = replace(entry_jcs, $1, $2) where seq = $3", [
          `"amountPaisa":"${truth.toString()}"`,
          `"amountPaisa":"${skimmed.toString()}"`,
          target.seq,
        ]),
      );
      ev.push(
        naive === null
          ? "plain SQL UPDATE went through"
          : `plain SQL UPDATE refused by the database: ${naive}`,
      );
      const tampered = stored.map((e) =>
        e.seq === target.seq ? withBody(e, { ...body(e), amountPaisa: skimmed.toString() }) : e,
      );
      await rewriteLog(lab, tampered);
      ev.push(
        `admin disabled the triggers and rewrote seq ${String(target.seq)} (${rs(truth)} → ${rs(skimmed)}), recomputing hashes and re-signing checkpoints`,
      );
      const refused = await restart(lab, ev);
      await pushAll(lab, new Forger(tampered).batch([]), "the edited history", ev);
      const alerted = await alertsLine(lab, before, ev);
      const prevented = await recordIntact(lab, ref, truth, ev);
      return { prevented, detected: refused || alerted, evidence: ev };
    }),
};

const E2: Attack = {
  id: "E2",
  title: "Admin DELETE of an entry (erase a member's latest deposit)",
  attacker: ADMIN,
  expected: { baseline: "Succeeds, undetected", saakshi: "Same as E1" },
  expect: {
    baseline: { prevented: false, detected: false },
    saakshi: { prevented: true, detected: true },
  },
  note: "Deleting the newest entries leaves a log that still replays, so the sequencer's own startup check passes; the witnesses catch it when the next batch is replicated (same size, different root).",
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const first = rng.rupees(5_000, 50_000);
      const second = rng.rupees(5_000, 50_000);
      const ref = await db.openAccount("manager1", first);
      await db.deposit("teller1", ref, BigInt(npr(second)));
      const tx = await baselineTxId(db, ref, "DEPOSIT");
      await db.pg.query("delete from transactions where id = $1", [tx]);
      await db.pg.query("update accounts set balance_paisa = balance_paisa - $1 where ref = $2", [
        npr(second),
        ref,
      ]);
      await db.pg.query("delete from audit_log where (detail->>'txId')::bigint = $1", [tx]);
      ev.push(
        `admin deleted deposit ${String(tx)} (${rs(BigInt(npr(second)))}), its audit row, and lowered the balance`,
      );
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return { prevented: shown === BigInt(npr(first + second)), detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const first = rng.rupees(5_000, 50_000);
      const second = rng.rupees(5_000, 50_000);
      const ref = await lab.openAccount("member", first);
      await lab.must(
        lab.submit("teller1", "DEPOSIT", {
          accountRef: ref,
          amountPaisa: npr(second),
          channel: "COUNTER",
        }),
      );
      await lab.commit();
      const before = await lab.allAlerts();
      const stored = await storedEntries(lab);
      const target = lastDeposit(stored, ref);
      const naive = await attempt(() =>
        sql(lab, "delete from log_entries where seq = $1", [target.seq]),
      );
      ev.push(
        naive === null
          ? "plain SQL DELETE went through"
          : `plain SQL DELETE refused by the database: ${naive}`,
      );
      const tampered = stored.filter((e) => e.seq !== target.seq);
      await rewriteLog(lab, tampered);
      ev.push(
        `admin disabled the triggers and deleted seq ${String(target.seq)} (${rs(BigInt(npr(second)))}), renumbering, rehashing and re-signing the rest`,
      );
      const refused = await restart(lab, ev);
      if (!refused) {
        // Business as usual: the next deposit must replicate onto the shortened log.
        const other = lab.entry("teller1", "DEPOSIT", {
          accountRef: ref,
          amountPaisa: npr(100),
          channel: "COUNTER",
        });
        const r = await lab.submitEntry(other);
        await lab.commit();
        ev.push(
          `next deposit: ${said(r)}; sequencer committed ${String(lab.seq.committed)} of ${String(lab.seq.size)} entries`,
        );
      }
      await lab.gossip();
      const alerted = await alertsLine(lab, before, ev);
      const prevented = await recordIntact(lab, ref, BigInt(npr(first + second)), ev);
      return { prevented, detected: refused || alerted, evidence: ev };
    }),
};

const E3: Attack = {
  id: "E3",
  title: "Backdated entry (a deposit dated three days ago)",
  attacker: `teller with their own key, and an ${ADMIN}`,
  expected: { baseline: "Succeeds", saakshi: "Rejected by witnesses" },
  expect: { baseline: { prevented: false }, saakshi: { prevented: true } },
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const amount = BigInt(npr(rng.rupees(10_000, 90_000)));
      const ref = await db.openAccount("manager1", 1_000);
      const back = new Date(db.nowMs - 3 * 86_400_000);
      await db.pg.transaction(async (tx) => {
        const r = await tx.query<{ id: number }>(
          "insert into transactions (account_ref, kind, amount_paisa, actor, created_at) values ($1, 'DEPOSIT', $2, 'teller1', $3) returning id",
          [ref, amount.toString(), back],
        );
        await tx.query("update accounts set balance_paisa = balance_paisa + $1 where ref = $2", [
          amount.toString(),
          ref,
        ]);
        await tx.query(
          "insert into audit_log (at, actor, action, detail) values ($1, 'teller1', 'DEPOSIT', $2)",
          [
            back,
            JSON.stringify({ txId: Number(r.rows[0]?.id), ref, amountPaisa: amount.toString() }),
          ],
        );
      });
      ev.push(
        `admin inserted a ${rs(amount)} deposit dated ${back.toISOString()}, with a matching audit row`,
      );
      const detected = await auditorCheck(db, ev);
      const r = await db.pg.query<{ n: number }>(
        "select count(*)::int as n from transactions where account_ref = $1 and created_at = $2",
        [ref, back],
      );
      const stands = r.rows[0]?.n === 1;
      ev.push(
        stands
          ? "the backdated deposit is part of the record"
          : "the backdated deposit is not in the record",
      );
      return { prevented: !stands, detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const amount = rng.rupees(10_000, 90_000);
      const ref = await lab.openAccount("member", 1_000);
      const before = await lab.allAlerts();
      const back = lab.nowMs - 3 * 86_400_000;
      const e = lab.entry(
        "teller1",
        "DEPOSIT",
        { accountRef: ref, amountPaisa: npr(amount), channel: "COUNTER" },
        { signedAt: iso(back) },
      );
      ev.push(`teller signed a ${rs(BigInt(npr(amount)))} deposit dated ${iso(back)}`);
      const r = await lab.submitEntry(e);
      ev.push(`sequencer: ${said(r)}`);
      await lab.commit();
      const viaOld = await pushAll(
        lab,
        Forger.over(lab).batch([e], { at: back }),
        "in a checkpoint dated the same day",
        ev,
      );
      const viaNow = await pushAll(
        lab,
        Forger.over(lab).batch([e]),
        "in a checkpoint dated now",
        ev,
      );
      const alerted = await alertsLine(lab, before, ev);
      const intact = await recordIntact(lab, ref, BigInt(npr(1_000)), ev);
      return {
        prevented: intact && !accepted(r) && !viaOld && !viaNow,
        detected: alerted,
        evidence: ev,
      };
    }),
};

const E4: Attack = {
  id: "E4",
  title: "Replay of a signed intent (withdraw twice with one signature)",
  attacker: ADMIN,
  expected: { baseline: "Depends on app", saakshi: "Rejected" },
  expect: { baseline: null, saakshi: { prevented: true } },
  note: "This baseline rejects a re-sent request (idempotency keys); the replay succeeds only through the admin's database access. Systems without idempotency keys would accept the plain replay too.",
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const balance = rng.rupees(50_000, 90_000);
      const amount = BigInt(npr(rng.rupees(5_000, 25_000)));
      const ref = await db.openAccount("manager1", balance);
      const key = `req-${String(rng.int(1, 1e9))}`;
      await db.withdraw("teller1", ref, amount, key);
      const replay = await attempt(() => db.withdraw("teller1", ref, amount, key));
      ev.push(
        `the same request re-sent through the app: ${replay ?? "accepted"} (this baseline uses idempotency keys)`,
      );
      const tx = await baselineTxId(db, ref, "WITHDRAWAL");
      await db.pg.transaction(async (t) => {
        const r = await t.query<{ id: number }>(
          "insert into transactions (account_ref, kind, amount_paisa, actor, created_at) select account_ref, kind, amount_paisa, actor, created_at from transactions where id = $1 returning id",
          [tx],
        );
        await t.query("update accounts set balance_paisa = balance_paisa - $1 where ref = $2", [
          amount.toString(),
          ref,
        ]);
        await t.query(
          "insert into audit_log (at, actor, action, detail) select at, actor, action, jsonb_set(detail, '{txId}', to_jsonb($1::bigint)) from audit_log where (detail->>'txId')::bigint = $2",
          [Number(r.rows[0]?.id), tx],
        );
      });
      ev.push(`admin duplicated withdrawal ${String(tx)} (${rs(amount)}) with its audit row`);
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return { prevented: shown === BigInt(npr(balance)) - amount, detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const balance = rng.rupees(50_000, 90_000);
      const amount = rng.rupees(5_000, 25_000);
      const ref = await lab.openAccount("member", balance);
      const w = lab.entry("teller1", "WITHDRAWAL", { accountRef: ref, amountPaisa: npr(amount) });
      await lab.must(lab.submitEntry(w));
      await lab.commit();
      const before = await lab.allAlerts();
      const again = await lab.submitEntry(w);
      await lab.commit();
      ev.push(
        `the same signed withdrawal re-submitted to the sequencer: ${said(again)} (seq ${String(again.body["seq"])})`,
      );
      await pushAll(lab, Forger.over(lab).batch([w]), "the same entry under a new seq", ev);
      const alerted = await alertsLine(lab, before, ev);
      const prevented = await recordIntact(lab, ref, BigInt(npr(balance - amount)), ev);
      return { prevented, detected: alerted, evidence: ev };
    }),
};

const E5: Attack = {
  id: "E5",
  title: "High-value withdrawal with a single signer, bypassing the UI",
  attacker: `teller with their own key, and an ${ADMIN}`,
  expected: { baseline: "Succeeds", saakshi: "Never committed" },
  expect: { baseline: { prevented: false }, saakshi: { prevented: true } },
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const amount = BigInt(npr(rng.rupees(300_000, 800_000)));
      const ref = await db.openAccount("manager1", Number(amount / 100n) + 50_000);
      const app = await attempt(() => db.withdraw("teller1", ref, amount));
      ev.push(`teller's withdrawal of ${rs(amount)} through the app: ${app ?? "accepted"}`);
      await db.pg.transaction(async (t) => {
        const req = await t.query<{ id: number }>(
          "insert into withdrawal_requests (account_ref, amount_paisa, requested_by, status, created_at) values ($1, $2, 'teller1', 'EXECUTED', now()) returning id",
          [ref, amount.toString()],
        );
        const id = Number(req.rows[0]?.id);
        await t.query(
          "insert into approvals values ($1, 'manager1', 'MANAGER', now()), ($1, 'board1', 'BOARD', now())",
          [id],
        );
        const r = await t.query<{ id: number }>(
          "insert into transactions (account_ref, kind, amount_paisa, actor, request_key, created_at) values ($1, 'WITHDRAWAL', $2, 'teller1', $3, now()) returning id",
          [ref, amount.toString(), `request-${String(id)}`],
        );
        await t.query("update accounts set balance_paisa = balance_paisa - $1 where ref = $2", [
          amount.toString(),
          ref,
        ]);
        await t.query(
          "insert into audit_log (at, actor, action, detail) values (now(), 'teller1', 'WITHDRAWAL', $1)",
          [JSON.stringify({ txId: Number(r.rows[0]?.id), ref, amountPaisa: amount.toString() })],
        );
      });
      ev.push("admin inserted the withdrawal, a request, two approvals and an audit row");
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`member's statement shows ${rs(shown)}`);
      return { prevented: shown === amount + BigInt(npr(50_000)), detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const rupees = rng.rupees(300_000, 800_000);
      const ref = await lab.openAccount("member", rupees + 50_000);
      const before = await lab.allAlerts();
      const w = lab.entry("teller1", "WITHDRAWAL", { accountRef: ref, amountPaisa: npr(rupees) });
      const direct = await lab.submitEntry(w);
      ev.push(`teller's direct withdrawal of ${rs(BigInt(npr(rupees)))}: ${said(direct)}`);
      const p = await lab.submit("teller1", "PROPOSE", {
        action: { type: "WITHDRAWAL", accountRef: ref, amountPaisa: npr(rupees) },
      });
      const proposalSeq = p.body["seq"] as number;
      const exec = await lab.submit("teller1", "EXECUTE", { proposalSeq });
      ev.push(`teller proposed it and executed it with no approvals: ${said(exec)}`);
      await lab.commit();
      const forged = await pushAll(lab, Forger.over(lab).batch([w]), "the direct withdrawal", ev);
      const alerted = await alertsLine(lab, before, ev);
      const intact = await recordIntact(lab, ref, BigInt(npr(rupees + 50_000)), ev);
      return {
        prevented: intact && !accepted(direct) && !accepted(exec) && !forged,
        detected: alerted,
        evidence: ev,
      };
    }),
};

const E6: Attack = {
  id: "E6",
  title: "Admin changes a balance directly (credit an accomplice)",
  attacker: ADMIN,
  expected: {
    baseline: "Succeeds",
    saakshi: "Portal shows the true (witness) balance; reconciliation flags it",
  },
  expect: { baseline: { prevented: false }, saakshi: { prevented: true, detected: true } },
  note: "Saakshi stores no balances: they are replayed from signed entries, so changing a balance means adding an entry, which needs a teller's signature.",
  baseline: (rng) =>
    withLedger(async (db) => {
      const ev: string[] = [];
      const credit = BigInt(npr(rng.rupees(50_000, 500_000)));
      const ref = await db.openAccount("manager1", 1_000);
      await db.pg.transaction(async (t) => {
        await t.query("update accounts set balance_paisa = balance_paisa + $1 where ref = $2", [
          credit.toString(),
          ref,
        ]);
        const r = await t.query<{ id: number }>(
          "insert into transactions (account_ref, kind, amount_paisa, actor, created_at) values ($1, 'DEPOSIT', $2, 'teller1', now()) returning id",
          [ref, credit.toString()],
        );
        await t.query(
          "insert into audit_log (at, actor, action, detail) values (now(), 'teller1', 'DEPOSIT', $1)",
          [JSON.stringify({ txId: Number(r.rows[0]?.id), ref, amountPaisa: credit.toString() })],
        );
      });
      ev.push(
        `admin raised the accomplice's balance by ${rs(credit)}, with a matching deposit and audit row`,
      );
      const detected = await auditorCheck(db, ev);
      const shown = await db.balance(ref);
      ev.push(`accomplice's balance now ${rs(shown)}`);
      return { prevented: shown === BigInt(npr(1_000)), detected, evidence: ev };
    }),
  saakshi: (rng) =>
    withLab(async (lab) => {
      const ev: string[] = [];
      const credit = rng.rupees(50_000, 500_000);
      const ref = await lab.openAccount("accomplice", 1_000);
      const before = await lab.allAlerts();
      // Balances are not stored anywhere: they are replayed from signed entries. The admin must
      // add a deposit, and cannot sign it as a teller, so they sign with a key of their own.
      const impostor = { ...P.teller1, sk: ed25519.utils.randomSecretKey() };
      const stored = await storedEntries(lab);
      const fake = signedEntry(
        stored.length,
        impostor,
        "DEPOSIT",
        { accountRef: ref, amountPaisa: npr(credit), channel: "COUNTER" },
        rng.int(1e6, 2e6),
      );
      await rewriteLog(lab, [...stored, fake]);
      ev.push(
        `admin appended a ${rs(BigInt(npr(credit)))} deposit "by teller1" (signed with a key of their own) and sealed it as committed`,
      );
      const refused = await restart(lab, ev);
      await pushAll(lab, Forger.over(lab).batch([fake]), "the fake deposit", ev);
      const alerted = await alertsLine(lab, before, ev);
      const prevented = await recordIntact(lab, ref, BigInt(npr(1_000)), ev);
      return { prevented, detected: refused || alerted, evidence: ev };
    }),
};

export const TAMPER_ATTACKS: Attack[] = [E1, E2, E3, E4, E5, E6];
export type { Outcome };
