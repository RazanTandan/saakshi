/**
 * Step 2.9 / 2.10: random interleavings of valid and malicious entries, checked against all
 * 8 invariants of Spec 02 §7. Runs: ADVERSARIAL_RUNS env var, else 300 (CI sets 1,000);
 * `pnpm --filter @saakshi/rules test:adversarial` runs 10,000.
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { base64urlnopad } from "@scure/base";
import type { Entry } from "@saakshi/shared";
import {
  accountView,
  activeHolds,
  isExpired,
  isValidRoleOrg,
  isLive,
  mayPropose,
  replay,
  stateHash,
  type ApplyResult,
  type State,
} from "../src/index.ts";
import { DEFAULT_POLICY, zAction } from "@saakshi/shared";
import {
  acct,
  accountIndex,
  genesisBody,
  HASH,
  iso,
  Ledger,
  LOG_ID,
  npr,
  P,
  person,
  ulid,
  served,
  type Person,
} from "./harness.ts";

const MODE = (import.meta as { env?: { MODE?: string } }).env?.MODE;
const RUNS = Number(process.env["ADVERSARIAL_RUNS"] ?? (MODE === "adversarial" ? 10_000 : 300));
/** Generous per-test timeout: roughly 0.25 s per run on a laptop, x4 headroom. */
const TIMEOUT = 60_000 + RUNS * 1000;

const STRANGER = person("stranger", "MANAGER", "COOP", "ktm");
/** A second FEDERATION governor, so same-org collusion on governance can be attempted. */
const GOV_FED2 = person("gov_fed2", "GOVERNOR", "FEDERATION");
const NEW_PEOPLE = [
  person("newteller", "TELLER", "COOP", "ktm"),
  person("newgov", "GOVERNOR", "FEDERATION"),
  person("teller1", "TELLER", "COOP", "ktm", "k_teller1_v2"), // same person as teller1
];
const ACTORS: Person[] = [...Object.values(P), GOV_FED2, ...NEW_PEOPLE, STRANGER];
const ACCOUNTS = ["a0", "a1", "a2", "a3"].map(acct);
const LOAN_IDS = [ulid(1, 5), ulid(2, 5), ulid(3, 5)];
const AMOUNTS = [1, 100, 25_000, 25_001, 150_000, 200_000, 200_001, 400_000, 2_000_000];
const ADVANCES = [0, 0, 0, 60, 3600, 86_400, 86_401, 604_801];
const KEY_IDS = ["k_teller1", "k_manager1", "k_board1", "k_auditor1", "k_newteller", "k_nobody"];

interface Attempt {
  entry: unknown;
  now: string;
  result?: ApplyResult;
}

type Mutation = "none" | "seq" | "replay" | "log" | "tamper" | "wrongKey" | "stale" | "future";

interface Op {
  kind: number;
  actor: number;
  account: number;
  account2: number;
  amount: number;
  loan: number;
  pick: number;
  flag: boolean;
  advance: number;
  mutation: Mutation;
}

const opArb: fc.Arbitrary<Op> = fc.record({
  kind: fc.nat({ max: 20 }),
  actor: fc.nat({ max: ACTORS.length - 1 }),
  account: fc.nat({ max: ACCOUNTS.length - 1 }),
  account2: fc.nat({ max: ACCOUNTS.length - 1 }),
  amount: fc.nat({ max: AMOUNTS.length - 1 }),
  loan: fc.nat({ max: LOAN_IDS.length - 1 }),
  pick: fc.nat({ max: 1000 }),
  flag: fc.boolean(),
  advance: fc.nat({ max: ADVANCES.length - 1 }),
  mutation: fc.oneof(
    { weight: 6, arbitrary: fc.constant<Mutation>("none") },
    {
      weight: 1,
      arbitrary: fc.constantFrom<Mutation>(
        "seq",
        "replay",
        "log",
        "tamper",
        "wrongKey",
        "stale",
        "future",
      ),
    },
  ),
});

const at = <T>(arr: readonly T[], i: number): T => {
  const v = arr[i % arr.length];
  if (v === undefined) throw new Error("empty pool");
  return v;
};

function keySpec(p: Person): Record<string, unknown> {
  return {
    keyId: p.keyId,
    publicKey: base64urlnopad.encode(p.pk),
    role: p.role,
    personId: p.personId,
    orgId: p.orgId,
    ...(p.branchId === undefined ? {} : { branchId: p.branchId }),
  };
}

/** Turns an abstract op into [entry kind, body] against the current ledger. */
function build(l: Ledger, op: Op): [Entry["signed"]["kind"] | "DRIVE", unknown] {
  const ref = at(ACCOUNTS, op.account);
  const amountPaisa = npr(at(AMOUNTS, op.amount));
  const proposals = [...l.state.proposals.keys()];
  const proposalSeq =
    proposals.length > 0 && op.pick % 10 !== 0
      ? at(proposals, op.pick)
      : op.pick % (l.state.nextSeq + 2);
  const anySeq = op.pick % Math.max(1, l.state.nextSeq);
  switch (op.kind) {
    case 0:
    case 1:
      return ["DEPOSIT", { accountRef: ref, amountPaisa, channel: op.flag ? "COUNTER" : "FIELD" }];
    case 2:
      return ["WITHDRAWAL", { accountRef: ref, amountPaisa }];
    case 3: {
      // Prefer a real loan and an amount it can absorb, so repayments are often accepted.
      const loans = [...l.state.loans.entries()];
      const real = op.pick % 4 !== 0 && loans.length > 0 ? at(loans, op.loan) : undefined;
      const loanId = real?.[0] ?? at(LOAN_IDS, op.loan);
      const cap = real === undefined ? BigInt(amountPaisa) : real[1].outstanding;
      const amt = cap > 0n && BigInt(amountPaisa) > cap ? cap : BigInt(amountPaisa);
      return [
        "LOAN_REPAYMENT",
        { loanId, amountPaisa: amt.toString(), source: op.flag ? "CASH" : "ACCOUNT" },
      ];
    }
    case 4:
      return ["PROPOSE", { action: { type: "WITHDRAWAL", accountRef: ref, amountPaisa } }];
    case 5:
      return [
        "PROPOSE",
        {
          action: {
            type: "LOAN_DISBURSE",
            loanId: at(LOAN_IDS, op.loan),
            borrowerAccountRef: ref,
            amountPaisa,
            relatedParty: op.flag,
            collateralDocHash: HASH,
            purposeCode: "SME",
          },
        },
      ];
    case 6:
      return [
        "PROPOSE",
        { action: { type: "REVERSAL", targetSeq: anySeq, reasonCode: "FIX", memoHash: HASH } },
      ];
    case 7:
      return ["PROPOSE", { action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH } }];
    case 8:
      return [
        "PROPOSE",
        {
          action: {
            type: "ACCOUNT_REKEY",
            oldAccountRef: ref,
            newAccountRef: at(ACCOUNTS, op.account2),
            kycDocHash: HASH,
          },
        },
      ];
    case 9:
      return [
        "PROPOSE",
        {
          action: {
            type: "CASH_COUNT",
            branchId: op.flag ? "ktm" : "pkr",
            countedPaisa: amountPaisa,
          },
        },
      ];
    case 10:
      return ["PROPOSE", { action: { type: "GOV_ADD_KEY", ...keySpec(at(NEW_PEOPLE, op.pick)) } }];
    case 11:
      return [
        "PROPOSE",
        { action: { type: "GOV_REVOKE_KEY", keyId: at(KEY_IDS, op.pick), reasonCode: "TEST" } },
      ];
    case 12:
    case 13:
    case 14:
      return ["APPROVE", { proposalSeq }];
    case 15:
      return ["VETO", { proposalSeq, reasonCode: "VETO" }];
    case 16:
      return ["CANCEL", { proposalSeq, reasonCode: "CANCEL" }];
    case 17:
      return ["EXECUTE", { proposalSeq }];
    default:
      return ["DRIVE", { proposalSeq }];
  }
}

/**
 * DRIVE: take a live proposal through its happy path: fill each approval slot with an eligible
 * approver (respecting distinct orgs), optionally wait out the time-lock, then execute. Each
 * step is an ordinary entry that the engine may still reject (e.g. funds changed meanwhile).
 */
function drive(l: Ledger, op: Op, attempts: Attempt[]): void {
  const live = [...l.state.proposals.values()].filter((p) => isLive(p, l.nowMs));
  if (live.length === 0) return;
  const p = at(live, op.pick);
  const submit = (who: Person, kind: "APPROVE" | "EXECUTE"): void => {
    const entry = l.sign(who, kind, { proposalSeq: p.seq });
    attempts.push({ entry, now: l.now, result: l.apply(entry) });
  };
  const active = (): Person[] =>
    ACTORS.filter((a) => l.state.registry.get(a.keyId)?.status === "ACTIVE");
  p.required.forEach((req, slot) => {
    for (let n = p.approvals.filter((a) => a.slot === slot).length; n < req.count; n++) {
      const taken = p.approvals.filter((a) => a.slot === slot).map((a) => a.orgId);
      const who = active().find(
        (a) =>
          a.role === req.role &&
          a.personId !== p.proposerPerson &&
          !p.approvals.some((x) => x.personId === a.personId) &&
          // One drive in two plays a colluding attacker that ignores org distinctness.
          (op.account % 2 === 1 || req.distinctOrgs !== true || !taken.includes(a.orgId)),
      );
      if (who === undefined) return;
      submit(who, "APPROVE");
    }
  });
  if (op.flag && l.nowMs < p.eta) l.advance((p.eta - l.nowMs) / 1000);
  const executor = active().find((a) => mayPropose(a.role, p.action, l.state));
  if (executor !== undefined) submit(executor, "EXECUTE");
}

/**
 * "Smart" ops (one in three APPROVE/EXECUTE ops) target the newest live proposal with an actor
 * who can actually approve or execute it, so multi-party flows complete and invariants 3 and 6
 * are not checked vacuously.
 */
function smartActor(l: Ledger, kind: string, body: unknown, op: Op): [Person, unknown] | null {
  if (["DEPOSIT", "WITHDRAWAL", "LOAN_REPAYMENT"].includes(kind) && op.pick % 2 === 0) {
    const teller = ACTORS.find(
      (a) => a.role === "TELLER" && l.state.registry.get(a.keyId)?.status === "ACTIVE",
    );
    return teller === undefined ? null : [teller, body];
  }
  if (kind === "PROPOSE" && op.pick % 2 === 0) {
    const action = zAction.parse((body as { action: unknown }).action);
    const proposer = ACTORS.find(
      (a) =>
        l.state.registry.get(a.keyId)?.status === "ACTIVE" && mayPropose(a.role, action, l.state),
    );
    return proposer === undefined ? null : [proposer, body];
  }
  const every = kind === "VETO" ? 1 : 3;
  if (op.pick % every !== 0 || !["APPROVE", "EXECUTE", "VETO", "CANCEL"].includes(kind))
    return null;
  const live = [...l.state.proposals.values()].filter(
    (p) => isLive(p, l.nowMs) && (kind !== "VETO" || p.vetoBy.length > 0),
  );
  const p = live[live.length - 1];
  if (p === undefined) return null;
  const active = ACTORS.filter((a) => l.state.registry.get(a.keyId)?.status === "ACTIVE");
  const choice = active.find((a) => {
    switch (kind) {
      case "APPROVE":
        return (
          a.personId !== p.proposerPerson &&
          !p.approvals.some((x) => x.personId === a.personId) &&
          p.required.some((r) => r.role === a.role)
        );
      case "EXECUTE":
        return mayPropose(a.role, p.action, l.state);
      case "VETO":
        return p.vetoBy.includes(a.role);
      default:
        return a.personId === p.proposerPerson || a.role === "MANAGER";
    }
  });
  return choice === undefined ? null : [choice, { ...(body as object), proposalSeq: p.seq }];
}

function attempt(l: Ledger, op: Op, attempts: Attempt[]): ApplyResult {
  l.advance(at(ADVANCES, op.advance));
  const [builtKind, rawBody] = build(l, op);
  if (builtKind === "DRIVE") {
    drive(l, op, attempts);
    return { ok: true };
  }
  const kind = builtKind;
  const smart = smartActor(l, kind, rawBody, op);
  const actor = smart?.[0] ?? at(ACTORS, op.actor);
  const body = smart?.[1] ?? rawBody;
  const accepted = l.log;
  let entry: unknown;
  switch (op.mutation) {
    case "seq":
      entry = l.sign(actor, kind, body, { seq: l.state.nextSeq + 1 + (op.pick % 3) });
      break;
    case "replay": {
      const old =
        accepted.length > 0 ? at(accepted, op.pick).entry.signed.intentId : l.nextIntent();
      entry = l.sign(actor, kind, body, { intentId: old });
      break;
    }
    case "log":
      entry = l.sign(actor, kind, body, { logId: "evil-log" });
      break;
    case "tamper": {
      const e = l.sign(actor, kind, body);
      entry = {
        ...e,
        signed: { ...e.signed, body: { ...(e.signed.body as object), amountPaisa: "999999999" } },
      };
      break;
    }
    case "wrongKey":
      {
        // Sign with any OTHER key, but claim the actor's keyId.
        const others = ACTORS.filter((x) => x.keyId !== actor.keyId);
        entry = l.sign(at(others, op.actor), kind, body, { keyId: actor.keyId });
      }
      break;
    case "stale":
      entry = l.sign(actor, kind, body, { signedAt: iso(l.nowMs - 600_001) });
      break;
    case "future":
      entry = l.sign(actor, kind, body, { signedAt: iso(l.nowMs + 120_001) });
      break;
    case "none":
      entry = l.sign(actor, kind, body);
      break;
  }
  const r = l.apply(entry); // asserts invariant 8 (rejection purity) internally
  attempts.push({ entry, now: l.now, result: r });
  if (op.mutation !== "none" && op.mutation !== "replay") {
    // Every envelope attack must be rejected. (A "replay" may reuse a never-accepted id.)
    expect(r.ok, `mutation ${op.mutation} was accepted`).toBe(false);
  }
  return r;
}

// ---------------------------------------------------------------------------
// Invariants

const personOf = new Map(ACTORS.map((p) => [p.keyId, p]));

function checkInvariants(l: Ledger): void {
  const s = l.state;
  // 1. balance >= 0, holds >= 0, holds <= balance.
  for (const [ref, a] of s.accounts) {
    const holds = activeHolds(s, ref, l.nowMs);
    expect(a.balance >= 0n, "balance >= 0").toBe(true);
    expect(holds >= 0n && holds <= a.balance, "0 <= holds <= balance").toBe(true);
  }
  // 2. balances equal an independent recomputation from the accepted entries.
  expect(independentBalances(l.log)).toEqual(
    new Map([...s.accounts].map(([ref, a]) => [ref, a.balance])),
  );
  // 3 + 6. executed proposals were properly approved, after their time-lock.
  checkExecutions(l.log, s);
  // 4. unique intents; each target reversed at most once.
  const intents = l.log.map((e) => e.entry.signed.intentId);
  expect(new Set(intents).size).toBe(intents.length);
  const reversalTargets = executedActions(l.log)
    .filter((a) => a.type === "REVERSAL")
    .map((a) => a["targetSeq"]);
  expect(new Set(reversalTargets).size).toBe(reversalTargets.length);
  // 5. active keys respect role/org rules; <= 1 active key per person.
  const activePersons = new Map<string, number>();
  for (const [keyId, k] of s.registry) {
    if (k.status !== "ACTIVE") continue;
    expect(isValidRoleOrg(k.role, k.orgId, k.branchId)).toBe(true);
    activePersons.set(k.personId, (activePersons.get(k.personId) ?? 0) + 1);
    expect(s.activeKeyByPerson.get(k.personId)).toBe(keyId);
  }
  for (const count of activePersons.values()) expect(count).toBe(1);
}

type AnyAction = Record<string, unknown> & { type: string };

function proposeAction(log: Ledger["log"], seq: number): AnyAction | undefined {
  const e = log.find((x) => x.entry.seq === seq);
  return e?.entry.signed.kind === "PROPOSE"
    ? (e.entry.signed.body as { action: AnyAction }).action
    : undefined;
}

function executedActions(log: Ledger["log"]): AnyAction[] {
  return log
    .filter((x) => x.entry.signed.kind === "EXECUTE")
    .map((x) => proposeAction(log, (x.entry.signed.body as { proposalSeq: number }).proposalSeq))
    .filter((a): a is AnyAction => a !== undefined);
}

/** Invariant 2's reference model: knows only effects, nothing about validity. */
function independentBalances(log: Ledger["log"]): Map<string, bigint> {
  const bal = new Map<string, bigint>();
  const borrower = new Map<string, string>();
  const add = (ref: string, d: bigint) => bal.set(ref, (bal.get(ref) ?? 0n) + d);
  const bySeq = new Map(log.map((x) => [x.entry.seq, x.entry]));
  const amount = (b: unknown) => BigInt((b as { amountPaisa: string }).amountPaisa);

  for (const { entry } of log) {
    const b = entry.signed.body as Record<string, unknown>;
    switch (entry.signed.kind) {
      case "DEPOSIT":
        add(b["accountRef"] as string, amount(b));
        break;
      case "WITHDRAWAL":
        add(b["accountRef"] as string, -amount(b));
        break;
      case "LOAN_REPAYMENT":
        if (b["source"] === "ACCOUNT") add(borrower.get(b["loanId"] as string) ?? "?", -amount(b));
        break;
      case "EXECUTE": {
        const action = proposeAction(log, b["proposalSeq"] as number);
        if (action === undefined) throw new Error("EXECUTE without PROPOSE");
        switch (action.type) {
          case "WITHDRAWAL":
            add(action["accountRef"] as string, -amount(action));
            break;
          case "LOAN_DISBURSE":
            borrower.set(action["loanId"] as string, action["borrowerAccountRef"] as string);
            add(action["borrowerAccountRef"] as string, amount(action));
            break;
          case "ACCOUNT_OPEN":
            add(action["accountRef"] as string, 0n);
            break;
          case "ACCOUNT_REKEY": {
            const from = action["oldAccountRef"] as string;
            const to = action["newAccountRef"] as string;
            bal.set(to, bal.get(from) ?? 0n);
            bal.set(from, 0n);
            for (const [loanId, who] of borrower) if (who === from) borrower.set(loanId, to);
            break;
          }
          case "REVERSAL": {
            const target = bySeq.get(action["targetSeq"] as number);
            if (target === undefined) throw new Error("reversal of unknown entry");
            const tb = target.signed.body as Record<string, unknown>;
            if (target.signed.kind === "DEPOSIT") add(tb["accountRef"] as string, -amount(tb));
            else if (target.signed.kind === "WITHDRAWAL")
              add(tb["accountRef"] as string, amount(tb));
            else if (target.signed.kind === "LOAN_REPAYMENT" && tb["source"] === "ACCOUNT") {
              add(borrower.get(tb["loanId"] as string) ?? "?", amount(tb));
            } else if (target.signed.kind === "EXECUTE") {
              const wd = proposeAction(log, tb["proposalSeq"] as number);
              if (wd?.type !== "WITHDRAWAL")
                throw new Error("reversal of a non-withdrawal EXECUTE");
              add(wd["accountRef"] as string, amount(wd));
            }
            break;
          }
        }
        break;
      }
    }
  }
  return bal;
}

function checkExecutions(log: Ledger["log"], s: State): void {
  log.forEach((x, i) => {
    if (x.entry.signed.kind !== "EXECUTE") return;
    const proposalSeq = (x.entry.signed.body as { proposalSeq: number }).proposalSeq;
    const proposal = s.proposals.get(proposalSeq);
    const proposer = log.find((y) => y.entry.seq === proposalSeq);
    if (proposal === undefined || proposer === undefined) throw new Error("missing proposal");
    const proposerPerson = personOf.get(proposer.entry.signed.keyId)?.personId;
    const approvers = log
      .slice(0, i)
      .filter(
        (y) =>
          y.entry.signed.kind === "APPROVE" &&
          (y.entry.signed.body as { proposalSeq: number }).proposalSeq === proposalSeq,
      )
      .map((y) => personOf.get(y.entry.signed.keyId))
      .filter((p): p is Person => p !== undefined);
    // 3. distinct, non-proposer persons; every requirement met by role; after the time-lock.
    const persons = approvers.map((p) => p.personId);
    expect(new Set(persons).size).toBe(persons.length);
    expect(persons).not.toContain(proposerPerson);
    for (const req of proposal.required) {
      const matching = approvers.filter((p) => p.role === req.role);
      expect(matching.length >= req.count, `requirement ${req.role} x${String(req.count)}`).toBe(
        true,
      );
      if (req.distinctOrgs === true) {
        expect(new Set(matching.map((p) => p.orgId)).size >= req.count).toBe(true);
      }
    }
    expect(Date.parse(x.now) >= proposal.eta).toBe(true);
    // 8. under a daily limit, no proposed withdrawal is paid without an approval (ADR-0020).
    if (proposal.action.type === "WITHDRAWAL") expect(persons.length).toBeGreaterThan(0);
    // 6. governance only with >= 2 distinct-org GOVERNOR approvals.
    if (proposal.action.type.startsWith("GOV_")) {
      const govOrgs = new Set(approvers.filter((p) => p.role === "GOVERNOR").map((p) => p.orgId));
      expect(govOrgs.size >= 2).toBe(true);
    }
  });
}

// ---------------------------------------------------------------------------

function setup(): Ledger {
  const l = new Ledger({ genesis: false });
  l.ok("govReg", "GENESIS", genesisBody(DEFAULT_POLICY, [...Object.values(P), GOV_FED2]));
  l.openAccount("a0", 500_000);
  l.openAccount("a1", 3_000_000);
  return l;
}

describe("adversarial generator (step 2.9)", () => {
  it(
    `all 8 invariants hold over ${String(RUNS)} random valid + malicious sequences`,
    async () => {
      await fc.assert(
        fc.property(fc.array(opArb, { minLength: 5, maxLength: 40 }), (ops) => {
          const l = setup();
          const attempts: Attempt[] = [];
          for (const op of ops) {
            attempt(l, op, attempts);
            checkInvariants(l);
          }
          // 7. determinism: an independent replay of the accepted log gives the same state hash.
          const fresh = replay(LOG_ID, l.log);
          expect(fresh.results.every((r) => r.ok)).toBe(true);
          expect(stateHash(fresh.state)).toBe(stateHash(l.state));
        }),
        { numRuns: RUNS },
      );
    },
    TIMEOUT,
  );

  it(
    "the generator actually exercises accepted multi-party flows (not just rejections)",
    { timeout: 60_000 },
    async () => {
      const counts = new Map<string, number>();
      const samples = await fc.sample(fc.array(opArb, { minLength: 30, maxLength: 40 }), {
        numRuns: 120,
        seed: 42,
      });
      samples.forEach((ops) => {
        const l = setup();
        const attempts: Attempt[] = [];
        for (const op of ops) {
          const before = l.log.length;
          attempt(l, op, attempts);
          if (l.log.length > before) {
            const e = l.log[l.log.length - 1]?.entry;
            const kind = e?.signed.kind ?? "?";
            counts.set(kind, (counts.get(kind) ?? 0) + 1);
            if (kind === "EXECUTE" && e !== undefined) {
              const seq = (e.signed.body as { proposalSeq: number }).proposalSeq;
              const type = l.state.proposals.get(seq)?.action.type ?? "?";
              counts.set(`EXECUTE:${type}`, (counts.get(`EXECUTE:${type}`) ?? 0) + 1);
            }
          }
        }
      });
      if (process.env["SHOW_COUNTS"] !== undefined)
        console.warn(Object.fromEntries([...counts].sort()));
      const mustOccur = [
        "DEPOSIT",
        "WITHDRAWAL",
        "LOAN_REPAYMENT",
        "PROPOSE",
        "VETO",
        "CANCEL",
        "EXECUTE:WITHDRAWAL",
        "EXECUTE:LOAN_DISBURSE",
        "EXECUTE:REVERSAL",
        "EXECUTE:ACCOUNT_OPEN",
        "EXECUTE:GOV_ADD_KEY",
        "EXECUTE:GOV_REVOKE_KEY",
      ];
      for (const kind of mustOccur) {
        expect(counts.get(kind) ?? 0, `${kind} accepted at least once`).toBeGreaterThan(0);
      }
    },
  );
});

// ---------------------------------------------------------------------------
// Step 6.1: the member portal's account-scoped view equals the full replay.

function checkAccountViews(l: Ledger): void {
  const s = l.state;
  const index = accountIndex(l.log);
  const includedAt = new Map(l.log.map((x) => [x.entry.seq, Date.parse(x.now)]));
  const ttl = DEFAULT_POLICY.proposalTtlSec;
  for (const ref of new Set([...index.keys(), ...s.accounts.keys()])) {
    // Follow card replacements back, as the portal does.
    let entries = served(l.log, index.get(ref) ?? []);
    let view = accountView({
      accountRef: ref,
      entries,
      nowMs: l.nowMs,
      proposalTtlSec: ttl,
      includedAt,
    });
    for (let i = 0; i < 5 && view.predecessors.length > 0; i++) {
      for (const p of view.predecessors)
        entries = [...entries, ...served(l.log, index.get(p) ?? [])];
      view = accountView({
        accountRef: ref,
        entries,
        nowMs: l.nowMs,
        proposalTtlSec: ttl,
        includedAt,
      });
    }
    expect(view.missingSeqs, "nothing referenced is missing").toEqual([]);
    // Extra entries about other accounts never change the answer.
    const whole = accountView({
      accountRef: ref,
      entries: l.log.map((x) => x.entry),
      nowMs: l.nowMs,
      proposalTtlSec: ttl,
      includedAt,
    });
    const seqs = new Set(view.history.map((h) => h.seq));
    expect({ ...whole, history: whole.history.filter((h) => seqs.has(h.seq)) }).toEqual(view);
    // ...and every entry that moved this account's money is among those the witness served.
    for (const h of whole.history) if (h.delta !== 0n) expect(seqs.has(h.seq)).toBe(true);
    const account = s.accounts.get(ref);
    expect(view.balance).toBe(account?.balance ?? 0n);
    if (account !== undefined) expect(view.status).toBe(account.status);
    else expect(["NONE", "PENDING"]).toContain(view.status);
    expect(view.holds).toBe(activeHolds(s, ref, l.nowMs));
    const loans = [...s.loans]
      .filter(([, loan]) => loan.borrower === ref)
      .map(([loanId, loan]) => [loanId, loan.outstanding]);
    expect(view.loans.map((loan) => [loan.loanId, loan.outstanding])).toEqual(loans);
    for (const p of view.proposals) {
      const full = s.proposals.get(p.seq);
      if (full === undefined) throw new Error("proposal unknown to the full replay");
      const expected = full.status === "OPEN" && isExpired(full, l.nowMs) ? "EXPIRED" : full.status;
      expect(p.status).toBe(expected);
      expect(p.expiresAt).toBe(full.expiresAt);
      expect(p.approvals).toBe(full.approvals.length);
    }
  }
}

describe("account-scoped view (step 6.1)", () => {
  it(
    `equals the full replay for every account over ${String(Math.max(50, Math.floor(RUNS / 3)))} random ledgers`,
    async () => {
      await fc.assert(
        fc.property(fc.array(opArb, { minLength: 10, maxLength: 40 }), (ops) => {
          const l = setup();
          const attempts: Attempt[] = [];
          for (const op of ops) attempt(l, op, attempts);
          checkAccountViews(l);
        }),
        { numRuns: Math.max(50, Math.floor(RUNS / 3)) },
      );
    },
    TIMEOUT,
  );
});

describe("determinism (step 2.10)", () => {
  it(
    "batch-split replay gives an identical stateHash, and rejected entries replay identically",
    async () => {
      await fc.assert(
        fc.property(
          fc.array(opArb, { minLength: 10, maxLength: 40 }),
          fc.array(fc.nat({ max: 10 }), { minLength: 1, maxLength: 8 }),
          (ops, cuts) => {
            const l = setup();
            const setupLen = l.log.length;
            const attempts: Attempt[] = [];
            for (const op of ops) attempt(l, op, attempts);
            const reference = stateHash(l.state);

            // Same accepted log, split into arbitrary batches applied one after another.
            const s = replay(LOG_ID, []).state;
            let i = 0;
            for (const cut of [...cuts, Number.MAX_SAFE_INTEGER]) {
              replay(LOG_ID, l.log.slice(i, i + cut), s);
              i += cut;
              if (i >= l.log.length) break;
            }
            expect(stateHash(s)).toBe(reference);

            // Full attempt sequence (setup + attacks) from scratch: same results, same hash.
            const again = replay(LOG_ID, [...l.log.slice(0, setupLen), ...attempts]);
            expect(again.results.slice(setupLen)).toEqual(attempts.map((a) => a.result));
            expect(stateHash(again.state)).toBe(reference);
          },
        ),
        { numRuns: Math.max(50, Math.floor(RUNS / 5)) },
      );
    },
    TIMEOUT,
  );
});
