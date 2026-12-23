import { describe, expect, it } from "vitest";
import { activeHolds, available } from "../src/index.ts";
import { acct, HASH, Ledger, npr, ulid } from "./harness.ts";

const dep = (ref: string, rupees: number) => ({
  accountRef: ref,
  amountPaisa: npr(rupees),
  channel: "COUNTER",
});
const wd = (ref: string, rupees: number) => ({ accountRef: ref, amountPaisa: npr(rupees) });
const proposeWd = (ref: string, rupees: number) => ({ type: "WITHDRAWAL", ...wd(ref, rupees) });

describe("DEPOSIT / WITHDRAWAL / LOAN_REPAYMENT (step 2.4)", () => {
  it("deposit credits the account and the signer's branch vault", () => {
    const l = new Ledger();
    const a = l.openAccount("alice");
    l.ok("teller1", "DEPOSIT", dep(a, 5000));
    l.ok("teller2", "DEPOSIT", dep(a, 700));
    expect(l.balance(a)).toBe(570_000n);
    expect(l.state.vault.get("ktm")).toBe(500_000n);
    expect(l.state.vault.get("pkr")).toBe(70_000n);
  });

  it("deposit requires an OPEN account", () => {
    const l = new Ledger();
    l.fails("teller1", "DEPOSIT", dep(acct("nobody"), 10), "account-not-open");
  });

  it("direct withdrawal up to tier 0 (Rs 25,000) inclusive", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 30_000);
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    expect(l.balance(a)).toBe(500_000n);
    expect(l.state.vault.get("ktm")).toBe(500_000n);
  });

  it("direct withdrawal above tier 0 is over-tier", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 30_000);
    l.fails("teller1", "WITHDRAWAL", { accountRef: a, amountPaisa: "2500001" }, "over-tier");
  });

  it("direct withdrawal cannot overdraw", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 100);
    l.fails("teller1", "WITHDRAWAL", wd(a, 101), "insufficient-funds");
    l.fails("teller1", "WITHDRAWAL", wd(acct("nobody"), 1), "account-not-open");
  });

  it("loan repayment from cash and from the account; no over-repayment", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 1000);
    const loanId = ulid(1, 9);
    const p = l.propose("manager1", {
      type: "LOAN_DISBURSE",
      loanId,
      borrowerAccountRef: a,
      amountPaisa: npr(10_000),
      relatedParty: false,
      collateralDocHash: HASH,
      purposeCode: "AGRI",
    });
    l.approve("board1", p);
    l.approve("board2", p);
    l.execute("manager1", p);
    expect(l.balance(a)).toBe(1_100_000n);

    l.ok("teller1", "LOAN_REPAYMENT", { loanId, amountPaisa: npr(4000), source: "CASH" });
    l.ok("teller1", "LOAN_REPAYMENT", { loanId, amountPaisa: npr(5000), source: "ACCOUNT" });
    expect(l.state.loans.get(loanId)?.outstanding).toBe(100_000n);
    expect(l.state.outstandingByBorrower.get(a)).toBe(100_000n);
    expect(l.balance(a)).toBe(600_000n);
    expect(l.state.vault.get("ktm")).toBe(500_000n); // 1000 deposit + 4000 cash repayment
    const over = { loanId, amountPaisa: npr(1001), source: "CASH" };
    l.fails("teller1", "LOAN_REPAYMENT", over, "over-repayment");
    const unknown = { loanId: ulid(2, 9), amountPaisa: "1", source: "CASH" };
    l.fails("teller1", "LOAN_REPAYMENT", unknown, "unknown-loan");

    l.ok("teller1", "WITHDRAWAL", wd(a, 5500));
    const fromAccount = { loanId, amountPaisa: npr(1000), source: "ACCOUNT" };
    l.fails("teller1", "LOAN_REPAYMENT", fromAccount, "insufficient-funds");
  });
});

describe("withdrawal proposals (step 2.5)", () => {
  it("tier 1 (<= Rs 2,00,000): hold, 1 manager approval, no time-lock", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", proposeWd(a, 150_000));
    expect(activeHolds(l.state, a, l.nowMs)).toBe(15_000_000n);
    expect(available(l.state, a, l.nowMs)).toBe(15_000_000n);
    // The hold protects the proposed amount from a parallel direct withdrawal.
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    l.ok("teller1", "WITHDRAWAL", wd(a, 25_000));
    l.fails("teller1", "WITHDRAWAL", wd(a, 1), "insufficient-funds");

    l.fails("teller1", "EXECUTE", { proposalSeq: p }, "insufficient-approvals");
    l.approve("manager1", p);
    l.execute("teller2", p);
    expect(l.balance(a)).toBe(0n);
    expect(activeHolds(l.state, a, l.nowMs)).toBe(0n);
    expect(l.state.vault.get("pkr")).toBe(-15_000_000n); // paid out at teller2's branch
    expect(l.state.proposals.get(p)?.status).toBe("EXECUTED");
  });

  it("proposing needs available funds", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 100_000);
    l.fails("teller1", "PROPOSE", { action: proposeWd(a, 100_001) }, "insufficient-funds");
    l.fails("teller1", "PROPOSE", { action: proposeWd(acct("x"), 1) }, "account-not-open");
  });

  it("self-approval is rejected, even by a manager approving their own proposal", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("manager1", proposeWd(a, 100_000));
    l.fails("manager1", "APPROVE", { proposalSeq: p }, "self-approval");
    l.approve("manager2", p);
    l.execute("manager1", p);
  });

  it("duplicate approval by the same person is rejected", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", proposeWd(a, 250_000)); // tier 2: MANAGER + BOARD
    l.approve("manager1", p);
    l.fails("manager1", "APPROVE", { proposalSeq: p }, "duplicate-approval");
  });

  it("a role that fills no open slot is rejected", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", proposeWd(a, 100_000)); // tier 1: 1 MANAGER
    l.fails("board1", "APPROVE", { proposalSeq: p }, "role-not-required");
    l.approve("manager1", p);
    l.fails("manager2", "APPROVE", { proposalSeq: p }, "role-not-required"); // slot full
  });

  it("tier 2 (> Rs 2,00,000): MANAGER + BOARD and a 24 h time-lock", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 500_000);
    const p = l.propose("teller1", proposeWd(a, 400_000));
    l.approve("manager1", p);
    l.fails("teller1", "EXECUTE", { proposalSeq: p }, "insufficient-approvals");
    l.approve("board1", p);
    l.fails("teller1", "EXECUTE", { proposalSeq: p }, "timelock-active");
    l.advance(86_399);
    l.fails("teller1", "EXECUTE", { proposalSeq: p }, "timelock-active");
    l.advance(1);
    l.execute("teller1", p);
    expect(l.balance(a)).toBe(10_000_000n);
  });

  it("only roles allowed to propose may execute", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", proposeWd(a, 100_000));
    l.approve("manager1", p);
    l.fails("board1", "EXECUTE", { proposalSeq: p }, "forbidden-role");
    l.fails("auditor1", "PROPOSE", { action: proposeWd(a, 1) }, "forbidden-role");
    l.fails("board1", "PROPOSE", { action: proposeWd(a, 1) }, "forbidden-role");
  });

  it("regulator vetoes within the window; holds are released", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 500_000);
    const p = l.propose("teller1", proposeWd(a, 400_000));
    l.approve("manager1", p);
    l.approve("board1", p);
    l.advance(3600);
    l.ok("regulator1", "VETO", { proposalSeq: p, reasonCode: "SUSPICIOUS" });
    expect(l.state.proposals.get(p)?.status).toBe("VETOED");
    expect(available(l.state, a, l.nowMs)).toBe(50_000_000n);
    l.advance(86_400);
    l.fails("teller1", "EXECUTE", { proposalSeq: p }, "not-open");
  });

  it("veto window closes at eta; tier 1 is not vetoable", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 900_000);
    const big = l.propose("teller1", proposeWd(a, 400_000));
    const small = l.propose("teller1", proposeWd(a, 100_000));
    l.fails("auditor1", "VETO", { proposalSeq: small, reasonCode: "X1" }, "not-vetoable");
    l.advance(86_400);
    l.fails("auditor1", "VETO", { proposalSeq: big, reasonCode: "X1" }, "veto-window-closed");
  });

  it("proposals expire after 7 days and their holds lapse", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", proposeWd(a, 100_000));
    l.advance(604_800); // exactly at expiresAt: still live
    expect(activeHolds(l.state, a, l.nowMs)).toBe(10_000_000n);
    l.advance(1);
    expect(activeHolds(l.state, a, l.nowMs)).toBe(0n);
    l.fails("manager1", "APPROVE", { proposalSeq: p }, "expired");
    l.fails("teller1", "EXECUTE", { proposalSeq: p }, "expired");
    l.fails("regulator1", "VETO", { proposalSeq: p, reasonCode: "X1" }, "expired");
  });

  it("cancel by the proposer or a manager; nobody else", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p1 = l.propose("teller1", proposeWd(a, 50_000));
    const p2 = l.propose("teller1", proposeWd(a, 50_000));
    l.fails("teller2", "CANCEL", { proposalSeq: p1, reasonCode: "X1" }, "forbidden-role");
    l.ok("teller1", "CANCEL", { proposalSeq: p1, reasonCode: "MISTAKE" });
    l.ok("manager2", "CANCEL", { proposalSeq: p2, reasonCode: "MISTAKE" });
    l.fails("teller1", "CANCEL", { proposalSeq: p1, reasonCode: "X1" }, "not-open");
    expect(activeHolds(l.state, a, l.nowMs)).toBe(0n);
  });

  it("APPROVE / EXECUTE of a non-proposal seq is not-open", () => {
    const l = new Ledger();
    l.openAccount("alice");
    l.fails("manager1", "APPROVE", { proposalSeq: 0 }, "not-open");
    l.fails("teller1", "EXECUTE", { proposalSeq: 999 }, "not-open");
  });
});
