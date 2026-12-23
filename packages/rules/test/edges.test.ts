import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@saakshi/shared";
import { canonicalState, stateHash } from "../src/index.ts";
import { must } from "../src/state.ts";
import { acct, genesisBody, HASH, Ledger, npr, ulid } from "./harness.ts";

const reversal = (targetSeq: number) => ({
  type: "REVERSAL",
  targetSeq,
  reasonCode: "WRONG_AMOUNT",
  memoHash: HASH,
});

function rekey(l: Ledger, from: string, to: string): void {
  const p = l.propose("manager1", {
    type: "ACCOUNT_REKEY",
    oldAccountRef: from,
    newAccountRef: to,
    kycDocHash: HASH,
  });
  l.approve("manager2", p);
  l.approve("auditor1", p);
  l.execute("manager1", p);
}

describe("edge cases", () => {
  it("GENESIS for another log is wrong-log", () => {
    const l = new Ledger({ genesis: false });
    const e = l.sign("govReg", "GENESIS", genesisBody(), { logId: "other-log" });
    expect(l.apply(e)).toEqual({ ok: false, code: "wrong-log" });
  });

  it("entries on a re-keyed (CLOSED) account cannot be reversed (documented choice)", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 1000);
    const dep = l.state.nextSeq - 1;
    const wd = l.ok("teller1", "WITHDRAWAL", { accountRef: a, amountPaisa: npr(100) });
    rekey(l, a, acct("alice-2"));
    // Proposing checks only the target; the account state is checked at EXECUTE.
    for (const target of [dep, wd]) {
      const p = l.propose("teller1", reversal(target));
      l.approve("manager1", p);
      l.fails("teller1", "EXECUTE", { proposalSeq: p }, "account-not-open");
    }
  });

  it("re-key moves only the old account's loans", () => {
    const l = new Ledger();
    const a = l.openAccount("alice");
    const b = l.openAccount("bob");
    const ids = [ulid(1, 3), ulid(2, 3)];
    [a, b].forEach((borrower, i) => {
      const p = l.propose("manager1", {
        type: "LOAN_DISBURSE",
        loanId: ids[i],
        borrowerAccountRef: borrower,
        amountPaisa: npr(1000),
        relatedParty: false,
        collateralDocHash: HASH,
        purposeCode: "SME",
      });
      l.approve("board1", p);
      l.approve("board2", p);
      l.execute("manager1", p);
    });
    const a2 = acct("alice-2");
    rekey(l, a, a2);
    expect(l.state.loans.get(ids[0] ?? "")?.borrower).toBe(a2);
    expect(l.state.loans.get(ids[1] ?? "")?.borrower).toBe(b);
  });

  it("a veto by a role the proposal's policy does not list is forbidden", () => {
    const policy = {
      ...DEFAULT_POLICY,
      withdrawalTiers: DEFAULT_POLICY.withdrawalTiers.map((t, i) =>
        i === 2 ? { ...t, vetoBy: ["REGULATOR" as const] } : t,
      ),
    };
    const l = new Ledger({ policy });
    const a = l.openAccount("alice", 500_000);
    const p = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(400_000),
    });
    l.fails("auditor1", "VETO", { proposalSeq: p, reasonCode: "X1" }, "forbidden-role");
    l.ok("regulator1", "VETO", { proposalSeq: p, reasonCode: "X1" });
  });

  it("canonicalState is stable text and hashes to stateHash's input", () => {
    const l = new Ledger();
    l.openAccount("alice", 10);
    const text = canonicalState(l.state);
    expect(text).toBe(canonicalState(l.state));
    expect(JSON.parse(text)).toMatchObject({ logId: "saakshi-test", nextSeq: l.state.nextSeq });
    expect(stateHash(l.state)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("must() throws on missing values (engine-bug guard)", () => {
    expect(must(0, "zero")).toBe(0);
    expect(() => must<number>(undefined, "thing")).toThrow("internal: missing thing");
    expect(() => must<number>(null, "thing")).toThrow("internal: missing thing");
  });
});
