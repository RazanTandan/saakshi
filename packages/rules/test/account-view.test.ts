/**
 * Step 6.1: the account-scoped view on hand-built ledgers, for cases the random generator
 * reaches rarely or never: card replacement, entries a witness left out, pending openings,
 * expiry, and the history rows the portal shows.
 */
import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@saakshi/shared";
import {
  accountsTouched,
  accountView,
  initialState,
  proposalAccounts,
  type AccountViewInput,
} from "../src/index.ts";
import { accountIndex, acct, HASH, Ledger, LOG_ID, npr, served, ulid } from "./harness.ts";

const TTL = DEFAULT_POLICY.proposalTtlSec;

function viewOf(l: Ledger, ref: string, extra: Partial<AccountViewInput> = {}) {
  const entries = served(l.log, accountIndex(l.log).get(ref) ?? []);
  return accountView({ accountRef: ref, entries, nowMs: l.nowMs, proposalTtlSec: TTL, ...extra });
}

describe("accountView (step 6.1)", () => {
  it("shows a pending opening, then the open account with its history and holds", () => {
    const l = new Ledger();
    const ref = acct("sita");
    const p = l.propose("teller1", { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH });
    expect(viewOf(l, ref)).toMatchObject({ status: "PENDING", balance: 0n });
    expect(viewOf(l, acct("nobody"))).toMatchObject({ status: "NONE", history: [] });

    l.approve("manager1", p);
    const open = l.execute("teller1", p);
    const dep = l.ok("teller1", "DEPOSIT", {
      accountRef: ref,
      amountPaisa: npr(50_000),
      channel: "COUNTER",
    });
    const wd = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: ref,
      amountPaisa: npr(30_000),
    });
    const v = viewOf(l, ref);
    expect(v).toMatchObject({
      status: "OPEN",
      openedSeq: open,
      balance: 5_000_000n,
      holds: 3_000_000n,
      available: 2_000_000n,
      missingSeqs: [],
    });
    expect(v.history.map((h) => [h.seq, h.kind, h.delta])).toEqual([
      [p, "PROPOSE", 0n],
      [p + 1, "APPROVE", 0n],
      [open, "EXECUTE", 0n],
      [dep, "DEPOSIT", 5_000_000n],
      [wd, "PROPOSE", 0n],
    ]);
    expect(v.proposals.map((x) => [x.seq, x.status])).toEqual([
      [p, "EXECUTED"],
      [wd, "OPEN"],
    ]);

    // After the proposal lifetime the hold lapses, as in the full engine.
    l.advance(TTL + 1);
    expect(viewOf(l, ref)).toMatchObject({ holds: 0n, available: 5_000_000n });
    expect(viewOf(l, ref).proposals.find((x) => x.seq === wd)?.status).toBe("EXPIRED");
  });

  it("links a reversed deposit to the entry that undid it", () => {
    const l = new Ledger();
    const ref = l.openAccount("ram");
    const dep = l.ok("teller1", "DEPOSIT", {
      accountRef: ref,
      amountPaisa: npr(50_000),
      channel: "COUNTER",
    });
    const rv = l.propose("teller1", {
      type: "REVERSAL",
      targetSeq: dep,
      reasonCode: "WRONG_AMOUNT",
      memoHash: HASH,
    });
    l.approve("manager1", rv);
    const undo = l.execute("teller1", rv);
    const v = viewOf(l, ref);
    expect(v.balance).toBe(0n);
    expect(v.history.find((h) => h.seq === dep)).toMatchObject({ reversedBy: undo });
    expect(v.history.find((h) => h.seq === undo)).toMatchObject({ delta: -5_000_000n });
    // The reversal is not shown on an unrelated account's view.
    const other = l.openAccount("hari", 10);
    expect(viewOf(l, other).proposals.some((p) => p.seq === rv)).toBe(false);
  });

  it("asks for the old account after a card replacement, then carries balance and loans", () => {
    const l = new Ledger();
    const a = l.openAccount("gita", 5000);
    const lp = l.propose("manager1", {
      type: "LOAN_DISBURSE",
      loanId: ulid(1, 7),
      borrowerAccountRef: a,
      amountPaisa: npr(10_000),
      relatedParty: false,
      collateralDocHash: HASH,
      purposeCode: "SME",
    });
    l.approve("board1", lp);
    l.approve("board2", lp);
    l.execute("manager1", lp);
    const b = acct("gita-new-card");
    const rk = l.propose("manager1", {
      type: "ACCOUNT_REKEY",
      oldAccountRef: a,
      newAccountRef: b,
      kycDocHash: HASH,
    });
    l.approve("manager2", rk);
    l.approve("auditor1", rk);
    l.execute("manager1", rk);
    l.ok("teller1", "LOAN_REPAYMENT", {
      loanId: ulid(1, 7),
      amountPaisa: npr(1000),
      source: "ACCOUNT",
    });

    // Only the new card's entries: the balance that moved over is unknown, so it says so.
    const partial = viewOf(l, b);
    expect(partial.predecessors).toEqual([a]);

    const index = accountIndex(l.log);
    const entries = served(l.log, [...(index.get(b) ?? []), ...(index.get(a) ?? [])]);
    const full = accountView({ accountRef: b, entries, nowMs: l.nowMs, proposalTtlSec: TTL });
    expect(full).toMatchObject({ status: "OPEN", balance: l.balance(b), predecessors: [] });
    expect(full.loans).toEqual([
      { loanId: ulid(1, 7), principal: 1_000_000n, outstanding: 900_000n, disbursedSeq: lp + 3 },
    ]);
    const old = accountView({ accountRef: a, entries, nowMs: l.nowMs, proposalTtlSec: TTL });
    expect(old).toMatchObject({ status: "CLOSED", balance: 0n, successor: b, loans: [] });
  });

  it("reports entries a witness left out instead of guessing", () => {
    const l = new Ledger();
    const ref = l.openAccount("maya", 50_000);
    const wd = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: ref,
      amountPaisa: npr(30_000),
    });
    l.approve("manager1", wd);
    const all = served(l.log, accountIndex(l.log).get(ref) ?? []);
    // Drop the withdrawal PROPOSE: its APPROVE now points at nothing.
    const v = accountView({
      accountRef: ref,
      entries: all.filter((e) => e.seq !== wd),
      nowMs: l.nowMs,
      proposalTtlSec: TTL,
    });
    expect(v.missingSeqs).toEqual([wd]);
    // A reversal whose target was left out.
    const dep = l.ok("teller1", "DEPOSIT", {
      accountRef: ref,
      amountPaisa: npr(5),
      channel: "COUNTER",
    });
    const rv = l.propose("teller1", {
      type: "REVERSAL",
      targetSeq: dep,
      reasonCode: "WRONG_AMOUNT",
      memoHash: HASH,
    });
    const entries = served(l.log, accountIndex(l.log).get(ref) ?? []).filter((e) => e.seq !== dep);
    const w = accountView({ accountRef: ref, entries, nowMs: l.nowMs, proposalTtlSec: TTL });
    expect(w.missingSeqs).toEqual([dep]);
    expect(w.proposals.some((p) => p.seq === rv)).toBe(true);
  });

  it("ignores duplicates and refuses entries that do not parse", () => {
    const l = new Ledger();
    const ref = l.openAccount("dup", 100);
    const entries = served(l.log, accountIndex(l.log).get(ref) ?? []);
    expect(viewOf(l, ref, { entries: [...entries, ...entries] }).balance).toBe(10_000n);
    expect(() => viewOf(l, ref, { entries: [{ seq: 1 }] })).toThrow(TypeError);
  });
});

describe("account index on entries not yet validated (step 6.1)", () => {
  // The sequencer asks which accounts an entry touches BEFORE the rules accept it.
  const raw = (kind: string, body: unknown) => ({ signed: { kind, body } });

  it("returns nothing for malformed bodies and unknown references", () => {
    const l = new Ledger();
    const s = l.state;
    expect(accountsTouched(raw("DEPOSIT", null), s)).toEqual([]);
    expect(accountsTouched(raw("DEPOSIT", { accountRef: 7 }), s)).toEqual([]);
    expect(accountsTouched(raw("LOAN_REPAYMENT", { loanId: ulid(9, 7) }), s)).toEqual([]);
    expect(accountsTouched(raw("LOAN_REPAYMENT", { loanId: 1 }), s)).toEqual([]);
    expect(accountsTouched(raw("APPROVE", { proposalSeq: 999 }), s)).toEqual([]);
    expect(accountsTouched(raw("APPROVE", { proposalSeq: "1" }), s)).toEqual([]);
    expect(accountsTouched(raw("GENESIS", {}), s)).toEqual([]);
    expect(proposalAccounts(s, 999, s)).toEqual([]);
  });

  it("resolves reversals of repayments to the borrower, and unknown targets to nothing", () => {
    const l = new Ledger();
    const a = l.openAccount("bina", 5000);
    const lp = l.propose("manager1", {
      type: "LOAN_DISBURSE",
      loanId: ulid(2, 7),
      borrowerAccountRef: a,
      amountPaisa: npr(10_000),
      relatedParty: false,
      collateralDocHash: HASH,
      purposeCode: "SME",
    });
    l.approve("board1", lp);
    l.approve("board2", lp);
    l.execute("manager1", lp);
    const rep = l.ok("teller1", "LOAN_REPAYMENT", {
      loanId: ulid(2, 7),
      amountPaisa: npr(1000),
      source: "CASH",
    });
    const before = structuredClone(l.state);
    const rv = l.propose("teller1", {
      type: "REVERSAL",
      targetSeq: rep,
      reasonCode: "WRONG_AMOUNT",
      memoHash: HASH,
    });
    expect(proposalAccounts(l.state, rv, before)).toEqual([a]);
    // Judged against a state that never saw the target, or lost the loan: nothing.
    expect(proposalAccounts(l.state, rv, initialState(LOG_ID))).toEqual([]);
    const noLoan = structuredClone(before);
    noLoan.loans.clear();
    expect(proposalAccounts(l.state, rv, noLoan)).toEqual([]);
  });
});

describe("accountView effects (step 6.1)", () => {
  it("applies reversals of withdrawals and repayments, vetoes and cancellations", () => {
    const l = new Ledger();
    const a = l.openAccount("kiran", 300_000);
    const wd = l.ok("teller1", "WITHDRAWAL", { accountRef: a, amountPaisa: npr(1000) });
    const lp = l.propose("manager1", {
      type: "LOAN_DISBURSE",
      loanId: ulid(3, 7),
      borrowerAccountRef: a,
      amountPaisa: npr(10_000),
      relatedParty: false,
      collateralDocHash: HASH,
      purposeCode: "SME",
    });
    l.approve("board1", lp);
    l.approve("board2", lp);
    l.execute("manager1", lp);
    const repAcct = l.ok("teller1", "LOAN_REPAYMENT", {
      loanId: ulid(3, 7),
      amountPaisa: npr(2000),
      source: "ACCOUNT",
    });
    const repCash = l.ok("teller1", "LOAN_REPAYMENT", {
      loanId: ulid(3, 7),
      amountPaisa: npr(500),
      source: "CASH",
    });
    for (const target of [wd, repAcct, repCash]) {
      const rv = l.propose("teller1", {
        type: "REVERSAL",
        targetSeq: target,
        reasonCode: "WRONG_AMOUNT",
        memoHash: HASH,
      });
      l.approve("manager1", rv);
      l.execute("teller1", rv);
    }
    const big = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(250_000),
    });
    l.ok("regulator1", "VETO", { proposalSeq: big, reasonCode: "RELATED_PARTY" });
    const small = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(30_000),
    });
    l.ok("teller1", "CANCEL", { proposalSeq: small, reasonCode: "MEMBER_REQUEST" });

    const v = viewOf(l, a);
    expect(v.balance).toBe(l.balance(a));
    expect(v.loans[0]?.outstanding).toBe(l.state.loans.get(ulid(3, 7))?.outstanding);
    expect(v.holds).toBe(0n);
    expect(v.proposals.find((p) => p.seq === big)?.status).toBe("VETOED");
    expect(v.proposals.find((p) => p.seq === small)?.status).toBe("CANCELLED");

    // Without the loan's entries, repayments and their reversals cannot be applied: flagged.
    const entries = served(l.log, accountIndex(l.log).get(a) ?? []).filter(
      (e) => e.seq !== lp && e.seq !== lp + 3,
    );
    expect(
      accountView({ accountRef: a, entries, nowMs: l.nowMs, proposalTtlSec: TTL }).missingSeqs,
    ).toContain(lp);
  });

  it("flags an executed reversal whose target was left out", () => {
    const l = new Ledger();
    const a = l.openAccount("asha", 100);
    const dep = l.ok("teller1", "DEPOSIT", {
      accountRef: a,
      amountPaisa: npr(5),
      channel: "COUNTER",
    });
    const rv = l.propose("teller1", {
      type: "REVERSAL",
      targetSeq: dep,
      reasonCode: "WRONG_AMOUNT",
      memoHash: HASH,
    });
    l.approve("manager1", rv);
    l.execute("teller1", rv);
    const entries = served(l.log, accountIndex(l.log).get(a) ?? []).filter((e) => e.seq !== dep);
    expect(
      accountView({ accountRef: a, entries, nowMs: l.nowMs, proposalTtlSec: TTL }).missingSeqs,
    ).toEqual([dep]);
  });

  it("refuses an entry whose body does not match its kind", () => {
    const l = new Ledger();
    const a = l.openAccount("bad", 100);
    const [first] = served(l.log, accountIndex(l.log).get(a) ?? []);
    const broken = { ...first, signed: { ...first?.signed, body: {} } };
    expect(() => viewOf(l, a, { entries: [broken] })).toThrow(TypeError);
  });
});
