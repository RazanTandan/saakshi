import { describe, expect, it } from "vitest";
import { base64urlnopad } from "@scure/base";
import { DEFAULT_POLICY, zPolicy } from "@saakshi/shared";
import { available, loanFlags } from "../src/index.ts";
import { acct, HASH, Ledger, npr, person, ulid } from "./harness.ts";

let loanCounter = 100;
const loan = (borrower: string, rupees: number, relatedParty = false) => ({
  type: "LOAN_DISBURSE",
  loanId: ulid(++loanCounter, 7),
  borrowerAccountRef: borrower,
  amountPaisa: npr(rupees),
  relatedParty,
  collateralDocHash: HASH,
  purposeCode: "SME",
});

describe("LOAN_DISBURSE flags and exposure (step 2.6)", () => {
  // Flag matrix: RELATED_PARTY x LARGE (> Rs 2,00,000) x EXPOSURE_LIMIT (> Rs 15,00,000 total).
  const cases: [string, number, boolean, number, string[]][] = [
    ["plain", 100_000, false, 0, []],
    ["related party", 100_000, true, 0, ["RELATED_PARTY"]],
    ["large", 200_001, false, 0, ["LARGE"]],
    ["boundary not large", 200_000, false, 0, []],
    ["exposure", 100_000, false, 1_450_000, ["EXPOSURE_LIMIT"]],
    ["exposure boundary", 100_000, false, 1_400_000, []],
    ["related + large", 300_000, true, 0, ["RELATED_PARTY", "LARGE"]],
    ["large + exposure", 300_000, false, 1_300_000, ["LARGE", "EXPOSURE_LIMIT"]],
    ["all three", 300_000, true, 1_300_000, ["RELATED_PARTY", "LARGE", "EXPOSURE_LIMIT"]],
  ];

  it.each(cases)("%s", (_name, rupees, related, existing, expectedFlags) => {
    const l = new Ledger();
    const a = l.openAccount("borrower");
    if (existing > 0) {
      const big = { ...loan(a, existing), relatedParty: false };
      const p0 = l.propose("manager1", big);
      l.approve("board1", p0);
      l.approve("board2", p0);
      l.approve("auditor1", p0); // LARGE -> flagged: needs auditor + 24 h
      l.advance(86_400);
      l.execute("manager1", p0);
    }
    const p = l.propose("board3", loan(a, rupees, related));
    const proposal = l.state.proposals.get(p);
    expect(proposal?.flags).toEqual(expectedFlags);
    const flagged = expectedFlags.length > 0;
    expect(proposal?.required).toEqual(
      flagged
        ? [
            { role: "BOARD", count: 2 },
            { role: "AUDITOR", count: 1 },
          ]
        : [{ role: "BOARD", count: 2 }],
    );
    expect((proposal?.eta ?? 0) - (proposal?.proposedAt ?? 0)).toBe(flagged ? 86_400_000 : 0);
    expect(proposal?.vetoBy).toEqual(flagged ? ["REGULATOR", "AUDITOR"] : []);
    // The exported preview (used by the staff app) agrees with what the ledger recorded.
    const preview = loanFlags(
      zPolicy.parse(DEFAULT_POLICY),
      { amountPaisa: BigInt(npr(rupees)), relatedParty: related },
      BigInt(npr(existing)),
    );
    expect(preview).toEqual(expectedFlags);
  });

  it("flagged loan: 2 board + auditor, time-lock, then disbursed", () => {
    const l = new Ledger();
    const a = l.openAccount("borrower");
    const p = l.propose("manager1", loan(a, 100_000, true));
    l.approve("board1", p);
    l.approve("board2", p);
    l.fails("manager1", "EXECUTE", { proposalSeq: p }, "insufficient-approvals");
    l.approve("auditor1", p);
    l.fails("manager1", "EXECUTE", { proposalSeq: p }, "timelock-active");
    l.advance(86_400);
    l.execute("board1", p);
    expect(l.balance(a)).toBe(10_000_000n);
  });

  it("exposure-changed: unflagged proposal becomes over-limit before execute", () => {
    const l = new Ledger();
    const a = l.openAccount("borrower");
    const first = l.propose("manager1", loan(a, 150_000)); // not flagged on its own
    const second = l.propose("manager1", loan(a, 150_000));
    for (const p of [first, second]) {
      l.approve("board1", p);
      l.approve("board2", p);
    }
    // Bring exposure up to the limit through a separate flagged loan.
    const big = l.propose("manager1", loan(a, 1_300_000));
    l.approve("board1", big);
    l.approve("board2", big);
    l.approve("auditor1", big);
    l.advance(86_400);
    l.execute("manager1", big);
    l.execute("manager1", first); // 1,450,000: within limit
    l.fails("manager1", "EXECUTE", { proposalSeq: second }, "exposure-changed");
  });

  it("rejects unknown borrower, reused loanId and wrong proposer roles", () => {
    const l = new Ledger();
    const a = l.openAccount("borrower");
    l.fails("manager1", "PROPOSE", { action: loan(acct("x"), 1000) }, "account-not-open");
    l.fails("teller1", "PROPOSE", { action: loan(a, 1000) }, "forbidden-role");
    const action = loan(a, 1000);
    const p = l.propose("manager1", action);
    l.approve("board1", p);
    l.approve("board2", p);
    l.execute("manager1", p);
    l.fails("manager1", "PROPOSE", { action }, "loan-exists");
  });
});

describe("REVERSAL, ACCOUNT_OPEN, ACCOUNT_REKEY, CASH_COUNT (step 2.7)", () => {
  const reversal = (targetSeq: number) => ({
    type: "REVERSAL",
    targetSeq,
    reasonCode: "WRONG_AMOUNT",
    memoHash: HASH,
  });

  it("reverses a deposit exactly once", () => {
    const l = new Ledger();
    const a = l.openAccount("alice");
    const d = l.ok("teller1", "DEPOSIT", {
      accountRef: a,
      amountPaisa: npr(5000),
      channel: "COUNTER",
    });
    const p = l.propose("teller1", reversal(d));
    l.fails("teller1", "PROPOSE", { action: reversal(d) }, "already-reversed"); // one open at a time
    l.approve("manager1", p);
    l.execute("teller1", p);
    expect(l.balance(a)).toBe(0n);
    expect(l.state.vault.get("ktm")).toBe(0n);
    l.fails("teller1", "PROPOSE", { action: reversal(d) }, "already-reversed");
  });

  it("reverses direct and proposal withdrawals and loan repayments", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const w = l.ok("teller1", "WITHDRAWAL", { accountRef: a, amountPaisa: npr(1000) });
    const pw = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(100_000),
    });
    l.approve("manager1", pw);
    const ex = l.execute("teller1", pw);
    for (const target of [w, ex]) {
      const r = l.propose("teller1", reversal(target));
      l.approve("manager1", r);
      l.execute("teller1", r);
    }
    expect(l.balance(a)).toBe(30_000_000n);

    const lp = l.propose("manager1", loan(a, 10_000));
    l.approve("board1", lp);
    l.approve("board2", lp);
    l.execute("manager1", lp);
    const loanId = (l.state.proposals.get(lp)?.action as { loanId: string }).loanId;
    const rep = l.ok("teller1", "LOAN_REPAYMENT", {
      loanId,
      amountPaisa: npr(2000),
      source: "ACCOUNT",
    });
    const cash = l.ok("teller1", "LOAN_REPAYMENT", {
      loanId,
      amountPaisa: npr(500),
      source: "CASH",
    });
    for (const target of [rep, cash]) {
      const r = l.propose("teller1", reversal(target));
      l.approve("manager1", r);
      l.execute("teller1", r);
    }
    expect(l.state.loans.get(loanId)?.outstanding).toBe(1_000_000n);
    expect(l.balance(a)).toBe(31_000_000n);
  });

  it("refuses non-reversible targets and reversals that would overdraw", () => {
    const l = new Ledger();
    const a = l.openAccount("alice");
    l.fails("teller1", "PROPOSE", { action: reversal(0) }, "not-reversible"); // GENESIS
    l.fails("teller1", "PROPOSE", { action: reversal(999) }, "not-reversible");
    const d = l.ok("teller1", "DEPOSIT", {
      accountRef: a,
      amountPaisa: npr(5000),
      channel: "COUNTER",
    });
    const r = l.propose("teller1", reversal(d));
    l.approve("manager1", r);
    l.ok("teller1", "WITHDRAWAL", { accountRef: a, amountPaisa: npr(4000) });
    l.fails("teller1", "EXECUTE", { proposalSeq: r }, "reversal-insufficient-funds");
  });

  it("opens an account once", () => {
    const l = new Ledger();
    const a = l.openAccount("alice");
    expect(l.state.accounts.get(a)).toMatchObject({ status: "OPEN", balance: 0n });
    const again = { type: "ACCOUNT_OPEN", accountRef: a, kycDocHash: HASH };
    l.fails("teller1", "PROPOSE", { action: again }, "account-exists");
    // Two racing proposals for the same new account: the second execute fails.
    const b = acct("bob");
    const p1 = l.propose("teller1", { type: "ACCOUNT_OPEN", accountRef: b, kycDocHash: HASH });
    const p2 = l.propose("teller2", { type: "ACCOUNT_OPEN", accountRef: b, kycDocHash: HASH });
    l.approve("manager1", p1);
    l.approve("manager1", p2);
    l.execute("teller1", p1);
    l.fails("teller2", "EXECUTE", { proposalSeq: p2 }, "account-exists");
  });

  it("re-keys an account: balance and loans move, old ref closes", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 5000);
    const lp = l.propose("manager1", loan(a, 10_000));
    l.approve("board1", lp);
    l.approve("board2", lp);
    l.execute("manager1", lp);
    const b = acct("alice-new-card");
    const rk = { type: "ACCOUNT_REKEY", oldAccountRef: a, newAccountRef: b, kycDocHash: HASH };
    l.fails("teller1", "PROPOSE", { action: rk }, "forbidden-role");
    const p = l.propose("manager1", rk);
    l.approve("manager2", p);
    l.fails("manager1", "EXECUTE", { proposalSeq: p }, "insufficient-approvals");
    l.approve("auditor1", p);
    l.execute("manager1", p);
    expect(l.state.accounts.get(a)).toMatchObject({ status: "CLOSED", balance: 0n });
    expect(l.balance(b)).toBe(1_500_000n);
    expect([...l.state.loans.values()][0]?.borrower).toBe(b);
    expect(l.state.outstandingByBorrower.get(b)).toBe(1_000_000n);
    expect(l.state.outstandingByBorrower.has(a)).toBe(false);
    l.fails(
      "teller1",
      "DEPOSIT",
      { accountRef: a, amountPaisa: "1", channel: "COUNTER" },
      "account-not-open",
    );
  });

  it("re-key refuses accounts with holds and existing new refs", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 100_000);
    const other = l.openAccount("other");
    l.fails(
      "manager1",
      "PROPOSE",
      {
        action: { type: "ACCOUNT_REKEY", oldAccountRef: a, newAccountRef: other, kycDocHash: HASH },
      },
      "account-exists",
    );
    l.propose("teller1", { type: "WITHDRAWAL", accountRef: a, amountPaisa: npr(50_000) });
    l.fails(
      "manager1",
      "PROPOSE",
      {
        action: {
          type: "ACCOUNT_REKEY",
          oldAccountRef: a,
          newAccountRef: acct("n"),
          kycDocHash: HASH,
        },
      },
      "account-has-holds",
    );
  });

  it("cash count records the variance without adjusting", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 10_000);
    const p = l.propose("teller1", {
      type: "CASH_COUNT",
      branchId: "ktm",
      countedPaisa: npr(9_900),
    });
    l.approve("manager1", p);
    l.fails("manager1", "EXECUTE", { proposalSeq: p }, "forbidden-role"); // only TELLER proposes
    l.execute("teller1", p);
    expect(l.state.cashVariances).toEqual([
      { seq: l.state.nextSeq - 1, branchId: "ktm", expected: 1_000_000n, counted: 990_000n },
    ]);
    expect(l.state.vault.get("ktm")).toBe(1_000_000n);
    expect(available(l.state, a, l.nowMs)).toBe(1_000_000n);
  });
});

describe("governance (step 2.8)", () => {
  const newTeller = person("teller9", "TELLER", "COOP", "ktm");
  const addKey = (p = newTeller) => ({
    type: "GOV_ADD_KEY",
    keyId: p.keyId,
    publicKey: base64urlnopad.encode(p.pk),
    role: p.role,
    personId: p.personId,
    orgId: p.orgId,
    ...(p.branchId === undefined ? {} : { branchId: p.branchId }),
  });

  it("adds a key with 2 GOVERNORs from distinct orgs after 24 h", () => {
    const l = new Ledger();
    const a = l.openAccount("alice");
    const p = l.propose("manager1", addKey());
    l.approve("govReg", p);
    l.fails("govReg", "APPROVE", { proposalSeq: p }, "duplicate-approval");
    l.fails("manager1", "EXECUTE", { proposalSeq: p }, "insufficient-approvals");
    l.approve("govAud", p);
    l.fails("manager1", "EXECUTE", { proposalSeq: p }, "timelock-active");
    l.advance(86_400);
    l.execute("manager1", p);
    expect(l.state.registry.get("k_teller9")?.status).toBe("ACTIVE");
    l.ok(newTeller, "DEPOSIT", { accountRef: a, amountPaisa: "100", channel: "FIELD" });
  });

  it("two GOVERNORs from the SAME org do not make a quorum", () => {
    const govReg2 = person("gov_reg2", "GOVERNOR", "REGULATOR");
    const l = new Ledger();
    // Add a second regulator governor (approved by two distinct orgs).
    const p0 = l.propose("govFed", addKey(govReg2));
    l.approve("govReg", p0);
    l.approve("govAud", p0);
    l.advance(86_400);
    l.execute("govFed", p0);

    const p = l.propose("manager1", addKey());
    l.approve("govReg", p);
    l.fails(govReg2, "APPROVE", { proposalSeq: p }, "role-not-required");
    l.approve("govFed", p);
    l.advance(86_400);
    l.execute("govAud", p);
  });

  it("managers may only propose keys for cooperative staff", () => {
    const l = new Ledger();
    const auditor2 = person("auditor2", "AUDITOR", "AUDITOR");
    l.fails("manager1", "PROPOSE", { action: addKey(auditor2) }, "forbidden-role");
    l.fails(
      "manager1",
      "PROPOSE",
      { action: { type: "GOV_REVOKE_KEY", keyId: "k_auditor1", reasonCode: "X1" } },
      "forbidden-role",
    );
    l.fails(
      "manager1",
      "PROPOSE",
      { action: { type: "GOV_SET_POLICY", policy: DEFAULT_POLICY } },
      "forbidden-role",
    );
    l.propose("govAud", addKey(auditor2));
  });

  it("enforces one active key per person, unique key ids and role/org rules", () => {
    const l = new Ledger();
    l.fails(
      "govReg",
      "PROPOSE",
      { action: addKey(person("teller1", "TELLER", "COOP", "ktm", "k_teller1_new")) },
      "person-has-key",
    );
    l.fails(
      "govReg",
      "PROPOSE",
      { action: addKey(person("fresh", "TELLER", "COOP", "ktm", "k_teller1")) },
      "key-exists",
    );
    l.fails(
      "govReg",
      "PROPOSE",
      { action: addKey(person("fresh", "REGULATOR", "COOP")) },
      "role-org-mismatch",
    );
    // Re-checked at execute: the person got a key through another proposal meanwhile.
    const x = person("dup", "BOARD", "COOP", undefined, "k_dup_a");
    const y = person("dup", "BOARD", "COOP", undefined, "k_dup_b");
    const p1 = l.propose("govReg", addKey(x));
    const p2 = l.propose("govReg", addKey(y));
    for (const p of [p1, p2]) {
      l.approve("govAud", p);
      l.approve("govFed", p);
    }
    l.advance(86_400);
    l.execute("govReg", p1);
    l.fails("govReg", "EXECUTE", { proposalSeq: p2 }, "person-has-key");
  });

  it("revokes a key immediately (no time-lock); the person may then get a new key", () => {
    const l = new Ledger();
    const p = l.propose("manager1", {
      type: "GOV_REVOKE_KEY",
      keyId: "k_teller1",
      reasonCode: "LOST_DEVICE",
    });
    l.approve("govReg", p);
    l.approve("govFed", p);
    l.execute("manager1", p);
    expect(l.state.registry.get("k_teller1")?.status).toBe("REVOKED");
    expect(l.state.activeKeyByPerson.has("teller1")).toBe(false);
    l.fails(
      "govReg",
      "PROPOSE",
      { action: { type: "GOV_REVOKE_KEY", keyId: "k_teller1", reasonCode: "X1" } },
      "revoked-key",
    );
    l.fails(
      "govReg",
      "PROPOSE",
      { action: { type: "GOV_REVOKE_KEY", keyId: "k_nobody", reasonCode: "X1" } },
      "unknown-key",
    );
    const replacement = person("teller1", "TELLER", "COOP", "ktm", "k_teller1_v2");
    const p2 = l.propose("manager1", addKey(replacement));
    l.approve("govReg", p2);
    l.approve("govAud", p2);
    l.advance(86_400);
    l.execute("manager1", p2);
  });

  it("approvals made before a key was revoked stay valid (documented choice)", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(100_000),
    });
    l.approve("manager1", p);
    const r = l.propose("govReg", {
      type: "GOV_REVOKE_KEY",
      keyId: "k_manager1",
      reasonCode: "LEFT_JOB",
    });
    l.approve("govAud", r);
    l.approve("govFed", r);
    l.execute("govReg", r);
    l.execute("teller1", p);
  });

  it("changes policy; invalid policies are refused", () => {
    const l = new Ledger();
    const bad = { ...DEFAULT_POLICY, withdrawalTiers: [] };
    l.fails(
      "govReg",
      "PROPOSE",
      { action: { type: "GOV_SET_POLICY", policy: bad } },
      "invalid-policy",
    );
    const stricter = { ...DEFAULT_POLICY, maxSignLagSec: 60 };
    const p = l.propose("govReg", { type: "GOV_SET_POLICY", policy: stricter });
    l.approve("govAud", p);
    l.approve("govFed", p);
    l.advance(86_400);
    l.execute("govReg", p);
    expect(l.state.policy?.maxSignLagSec).toBe(60);
  });

  it("an open proposal keeps the requirements it was proposed under", () => {
    const l = new Ledger();
    const a = l.openAccount("alice", 300_000);
    const p = l.propose("teller1", {
      type: "WITHDRAWAL",
      accountRef: a,
      amountPaisa: npr(100_000),
    });
    const tiers = DEFAULT_POLICY.withdrawalTiers;
    const tier1 = tiers[1];
    if (tier1 === undefined) throw new Error("fixture");
    const looser = {
      ...DEFAULT_POLICY,
      withdrawalTiers: [tiers[0], { ...tier1, require: [{ role: "BOARD", count: 1 }] }, tiers[2]],
    };
    const g = l.propose("govReg", { type: "GOV_SET_POLICY", policy: looser });
    l.approve("govAud", g);
    l.approve("govFed", g);
    l.advance(86_400);
    l.execute("govReg", g);
    l.fails("board1", "APPROVE", { proposalSeq: p }, "role-not-required");
  });
});
