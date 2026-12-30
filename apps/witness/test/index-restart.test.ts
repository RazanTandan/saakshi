import { beforeEach, describe, expect, it } from "vitest";
import { stateHash } from "@saakshi/rules";
import { entryLeafData, jcs, type Entry } from "@saakshi/shared";
import { b64url, cosignCheckpoint, leafHash, MerkleTree, signCheckpoint } from "@saakshi/tlog";
import { buildWitnessApp } from "../src/app.ts";
import { DrizzleStore } from "../src/store.ts";
import {
  acct,
  clock,
  genesisEntry,
  HASH,
  LOG_ID,
  npr,
  openPglite,
  openWitness,
  P,
  SEQUENCER_SK,
  signedEntry,
  T0,
  TestSequencer,
  type TestDb,
  WITNESS_SK,
  type WitnessId,
} from "./kit.ts";

beforeEach(() => {
  clock.ms = T0;
});

const ALICE = acct("alice");
const ALICE_NEW = acct("alice-new-card");
const BOB = acct("bob");
const LOAN_ID = `01JH8${"A1".padStart(21, "0")}`;

function openAccount(s: TestSequencer, ref: string, rupees: number): void {
  const p = s.add("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH },
  });
  s.add("manager1", "APPROVE", { proposalSeq: p.seq });
  s.add("teller1", "EXECUTE", { proposalSeq: p.seq });
  s.add("teller1", "DEPOSIT", { accountRef: ref, amountPaisa: npr(rupees), channel: "COUNTER" });
}

function reversal(s: TestSequencer, targetSeq: number): void {
  const action = { type: "REVERSAL", targetSeq, reasonCode: "WRONG_AMOUNT", memoHash: HASH };
  const p = s.add("teller1", "PROPOSE", { action });
  s.add("manager1", "APPROVE", { proposalSeq: p.seq });
  s.add("teller1", "EXECUTE", { proposalSeq: p.seq });
}

async function seqsOf(db: TestDb, ref: string): Promise<number[]> {
  const r = await db.pg.query<{ seq: string | number }>(
    "select seq from account_index where account_ref = $1 order by seq",
    [ref],
  );
  return r.rows.map((x) => Number(x.seq));
}

describe("account index", () => {
  it("indexes loans, repayments, reversals and re-keys under every account they touch", async () => {
    const { witness, db } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 5_000); // 1-4
    const loan = s.add("manager1", "PROPOSE", {
      action: {
        type: "LOAN_DISBURSE",
        loanId: LOAN_ID,
        borrowerAccountRef: ALICE,
        amountPaisa: npr(10_000),
        relatedParty: false,
        collateralDocHash: HASH,
        purposeCode: "SME",
      },
    }); // 5
    s.add("board1", "APPROVE", { proposalSeq: loan.seq });
    s.add("board2", "APPROVE", { proposalSeq: loan.seq });
    s.add("manager1", "EXECUTE", { proposalSeq: loan.seq }); // 8
    const rep = s.add("teller1", "LOAN_REPAYMENT", {
      loanId: LOAN_ID,
      amountPaisa: npr(2_000),
      source: "ACCOUNT",
    }); // 9
    reversal(s, 4); // 10-12: reverses the deposit
    reversal(s, rep.seq); // 13-15: reverses the repayment (resolved via the loan's borrower)
    const rk = s.add("manager1", "PROPOSE", {
      action: {
        type: "ACCOUNT_REKEY",
        oldAccountRef: ALICE,
        newAccountRef: ALICE_NEW,
        kycDocHash: HASH,
      },
    }); // 16
    s.add("manager2", "APPROVE", { proposalSeq: rk.seq });
    s.add("auditor1", "APPROVE", { proposalSeq: rk.seq });
    s.add("manager1", "EXECUTE", { proposalSeq: rk.seq }); // 19
    openAccount(s, BOB, 100); // 20-23
    const cash = s.add("teller1", "PROPOSE", {
      action: { type: "CASH_COUNT", branchId: "ktm", countedPaisa: npr(5_100) },
    }); // 24: touches no member account
    expect((await witness.submit(s.checkpoint())).status).toBe(200);

    expect(await seqsOf(db, ALICE)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1));
    expect(await seqsOf(db, ALICE_NEW)).toEqual([16, 17, 18, 19]);
    expect(await seqsOf(db, BOB)).toEqual([20, 21, 22, 23]);
    const all = await db.pg.query("select 1 from account_index where seq = $1", [cash.seq]);
    expect(all.rows).toHaveLength(0);
  });
});

describe("restart integrity", () => {
  async function seeded(): Promise<TestDb> {
    const { witness, db } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    await witness.submit(s.checkpoint());
    clock.ms += 10_000;
    openAccount(s, BOB, 100);
    await witness.submit(s.checkpoint());
    return db;
  }

  it("restarts into the same state and keeps accepting batches", async () => {
    const db = await seeded();
    const again = (await openWitness("regulator", { db })).witness;
    expect(again.size).toBe(9);
    expect(again.latestCheckpoint()?.json.treeSize).toBe(9);
    // Rebuild the sequencer's side exactly as seeded() did (same clock, same signatures).
    clock.ms = T0;
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    s.checkpoint();
    clock.ms += 10_000;
    openAccount(s, BOB, 100);
    s.checkpoint();
    clock.ms += 10_000;
    s.add("teller1", "DEPOSIT", { accountRef: BOB, amountPaisa: npr(50), channel: "COUNTER" });
    expect((await again.submit(s.checkpoint())).status).toBe(200);
    expect(again.size).toBe(10);
  });

  const tampering: [string, string, string][] = [
    ["a missing entry", "delete from entries where seq = 3", "corrupt-log"],
    [
      "a changed leaf hash",
      "update entries set leaf_hash = decode(repeat('00', 32), 'hex') where seq = 2",
      "corrupt-log",
    ],
    ["a missing checkpoint", "delete from checkpoints where tree_size = 5", "corrupt-log"],
    [
      "a changed checkpoint root",
      "update checkpoints set root_hash = decode(repeat('11', 32), 'hex') where tree_size = 9",
      "corrupt-log",
    ],
    [
      "a rule-breaking stored entry",
      "delete from entries where seq >= 5; update entries set checkpoint_size = 9",
      "corrupt-log",
    ],
  ];
  for (const [what, sql, code] of tampering) {
    it(`refuses to start on ${what}`, async () => {
      const db = await seeded();
      await db.pg.exec(sql);
      await expect(openWitness("regulator", { db })).rejects.toMatchObject({ code });
    });
  }

  /**
   * Rewrites Alice's deposit (seq 4) with every hash, root and sequencer signature made to match,
   * and puts `cosigner`'s cosignature in this witness's own slot (null: leaves the old one).
   */
  async function rewriteDeposit(
    db: TestDb,
    change: (e: Entry) => void,
    cosigner: { name: WitnessId; key: Uint8Array } | null,
  ): Promise<void> {
    const rows = await db.pg.query<{ entry_jcs: string }>(
      "select entry_jcs from entries order by seq",
    );
    const tree = new MerkleTree();
    for (const [i, row] of rows.rows.entries()) {
      const e = JSON.parse(row.entry_jcs) as Entry;
      if (i === 4) change(e);
      const leaf = leafHash(entryLeafData(e));
      tree.append(leaf);
      const text = jcs({ seq: e.seq, signed: e.signed, sig: e.sig });
      await db.pg.query("update entries set entry_jcs = $1, leaf_hash = $2 where seq = $3", [
        text,
        leaf,
        i,
      ]);
    }
    const cps = await db.pg.query<{ tree_size: number; timestamp: Date }>(
      "select tree_size, timestamp from checkpoints",
    );
    for (const c of cps.rows) {
      const size = c.tree_size;
      const timestamp = c.timestamp.toISOString();
      const cp = { logId: LOG_ID, treeSize: size, rootHash: tree.root(size), timestamp };
      await db.pg.query(
        "update checkpoints set root_hash = $1, sequencer_sig = $2, committed = true where tree_size = $3",
        [cp.rootHash, b64url.encode(signCheckpoint(cp, SEQUENCER_SK)), size],
      );
      if (cosigner === null) continue;
      const s = cosignCheckpoint(cp, cosigner.name, timestamp, cosigner.key);
      await db.pg.query("update checkpoints set my_cosignature = $1 where tree_size = $2", [
        JSON.stringify({ ...s, sig: b64url.encode(s.sig) }),
        size,
      ]);
    }
  }

  const inflate = (e: Entry): void => {
    (e.signed.body as Record<string, unknown>)["amountPaisa"] = npr(900_000);
  };

  it("restarts from its own cosignature into the same state", async () => {
    const { witness, db } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    await witness.submit(s.checkpoint());
    const again = (await openWitness("regulator", { db })).witness;
    expect(stateHash(again.rules)).toBe(s.stateHash());
  });

  const forged: [string, { name: WitnessId; key: Uint8Array } | null][] = [
    ["its old cosignature", null],
    ["a cosignature forged in its name", { name: "regulator", key: SEQUENCER_SK }],
    ["another witness's valid cosignature", { name: "auditor", key: WITNESS_SK.auditor }],
  ];
  for (const [what, cosigner] of forged) {
    it(`refuses a rewritten entry vouched for by ${what} (ADR-0019)`, async () => {
      const db = await seeded();
      await rewriteDeposit(db, inflate, cosigner);
      await expect(openWitness("regulator", { db })).rejects.toMatchObject({
        code: "corrupt-log",
        message: expect.stringContaining("stored seq 4 rejected: bad-signature") as string,
      });
    });
  }

  it("does not repeat the signature check on what it cosigned itself, but applies every rule", async () => {
    const own = { name: "regulator" as const, key: WITNESS_SK.regulator };
    const db = await seeded();
    await rewriteDeposit(db, inflate, own);
    expect((await openWitness("regulator", { db })).witness.size).toBe(9);
    await rewriteDeposit(db, (e) => (e.signed.keyId = "k_auditor1"), own);
    await expect(openWitness("regulator", { db })).rejects.toMatchObject({
      message: expect.stringContaining("stored seq 4 rejected: forbidden-role") as string,
    });
  });

  it("refuses to start when the stored GENESIS is not the configured one", async () => {
    const db = await seeded();
    const other = genesisEntry("other");
    const data = entryLeafData(other);
    await db.pg.query("update entries set entry_jcs = $1, leaf_hash = $2 where seq = 0", [
      new TextDecoder().decode(data),
      leafHash(data),
    ]);
    await expect(openWitness("regulator", { db })).rejects.toMatchObject({
      code: "genesis-mismatch",
    });
  });
});

describe("operations", () => {
  it("reports not-ready when the database is unreachable", async () => {
    const db = await openPglite();
    const store = new DrizzleStore(db.db);
    const { witness } = await openWitness("regulator", { db, store });
    store.ping = async () => {
      throw new Error("connection refused");
    };
    const app = await buildWitnessApp(witness);
    const res = await app.inject({ url: "/v1/health/ready" });
    expect(res.statusCode).toBe(503);
    expect((await app.inject({ url: "/v1/health/live" })).statusCode).toBe(200);
  });

  it("runs gossip on a timer until stopped", async () => {
    const { witness } = await openWitness("regulator");
    const seen: string[] = [];
    await new Promise<void>((resolve) => {
      witness.startGossip(5, async (url) => {
        seen.push(url);
        if (seen.length >= 4) resolve();
        return null;
      });
    });
    witness.stopGossip();
    const count = seen.length;
    await new Promise((r) => setTimeout(r, 30));
    expect(seen.length).toBe(count);
    expect(new Set(seen).size).toBe(2); // both peers, never itself
  });

  it("rejects vetoes signed by a revoked key", async () => {
    const { witness } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 500_000);
    const w = s.add("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(400_000) },
    });
    const g = s.add("govReg", "PROPOSE", {
      action: { type: "GOV_REVOKE_KEY", keyId: P.regulator1.keyId, reasonCode: "KEY_COMPROMISED" },
    });
    s.add("govAud", "APPROVE", { proposalSeq: g.seq });
    s.add("govFed", "APPROVE", { proposalSeq: g.seq });
    s.add("govReg", "EXECUTE", { proposalSeq: g.seq });
    expect((await witness.submit(s.checkpoint())).status).toBe(200);
    const v = signedEntry(
      0,
      P.regulator1,
      "VETO",
      { proposalSeq: w.seq, reasonCode: "SUSPICIOUS" },
      900,
    );
    expect(await witness.submitVeto({ signed: v.signed, sig: v.sig })).toEqual({
      status: 422,
      body: { error: "revoked-key" },
    });
  });
});
