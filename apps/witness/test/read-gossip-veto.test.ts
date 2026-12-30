import { beforeEach, describe, expect, it } from "vitest";
import { base64urlnopad } from "@scure/base";
import { entryLeafData, type Entry } from "@saakshi/shared";
import { witnessKeys } from "@saakshi/config";
import {
  b64,
  isCommitted,
  leafHash,
  signedCheckpointFromJson,
  verifyConsistency,
  verifyInclusion,
} from "@saakshi/tlog";
import { buildWitnessApp } from "../src/app.ts";
import { DrizzleStore } from "../src/store.ts";
import type { Witness } from "../src/witness.ts";
import {
  acct,
  clock,
  countingStore,
  HASH,
  network,
  npr,
  openPglite,
  openWitness,
  P,
  signedEntry,
  T0,
  TestSequencer,
} from "./kit.ts";

beforeEach(() => {
  clock.ms = T0;
});

const ALICE = acct("alice");
const BOB = acct("bob");

function openAccount(s: TestSequencer, ref: string, rupees: number): void {
  const p = s.add("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH },
  });
  s.add("manager1", "APPROVE", { proposalSeq: p.seq });
  s.add("teller1", "EXECUTE", { proposalSeq: p.seq });
  s.add("teller1", "DEPOSIT", { accountRef: ref, amountPaisa: npr(rupees), channel: "COUNTER" });
}

/** Submits a batch to every witness, forwarding cosignatures so later witnesses see a quorum. */
async function broadcast(
  ws: Witness[],
  batch: ReturnType<TestSequencer["checkpoint"]>,
): Promise<void> {
  const cosigs: unknown[] = [];
  for (const w of ws) {
    const r = await w.submit({
      ...batch,
      checkpoint: { ...batch.checkpoint, cosignatures: cosigs },
    });
    expect(r.status).toBe(200);
    cosigs.push(r.body["cosignature"]);
  }
}

describe("read API and proofs (step 3.4)", () => {
  it("serves account entries whose inclusion proofs verify against a committed checkpoint", async () => {
    const reg = (await openWitness("regulator")).witness;
    const aud = (await openWitness("auditor")).witness;
    const s = new TestSequencer();
    openAccount(s, ALICE, 50_000);
    openAccount(s, BOB, 1_000);
    s.add("teller1", "WITHDRAWAL", { accountRef: ALICE, amountPaisa: npr(2_000) });
    await broadcast([reg, aud], s.checkpoint());
    const app = await buildWitnessApp(aud);

    const res = await app.inject({ method: "GET", url: `/v1/accounts/${ALICE}` });
    expect(res.statusCode).toBe(200);
    const body = res.json<{ checkpoint: unknown; entries: { entry: Entry; proof: string[] }[] }>();
    const cp = signedCheckpointFromJson(body.checkpoint);
    expect(
      isCommitted(cp, {
        logId: cp.logId,
        sequencerPublicKey: base64urlnopad.decode(network().sequencerPublicKey),
        witnessKeys: witnessKeys(network()),
        quorum: 2,
      }),
    ).toBe(true);
    const seqs = body.entries.map((e) => e.entry.seq);
    // PROPOSE(1), APPROVE(2), EXECUTE(3), DEPOSIT(4), WITHDRAWAL(9): not Bob's entries.
    expect(seqs).toEqual([1, 2, 3, 4, 9]);
    for (const { entry, proof } of body.entries) {
      const ok = verifyInclusion(
        leafHash(entryLeafData(entry)),
        entry.seq,
        cp.treeSize,
        proof.map((p) => b64.decode(p)),
        cp.rootHash,
      );
      expect(ok, `seq ${String(entry.seq)} verifies`).toBe(true);
    }
  });

  it("serves inclusion and consistency proofs that verify with tlog", async () => {
    const { witness } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const first = s.checkpoint();
    await witness.submit(first);
    clock.ms += 10_000;
    openAccount(s, BOB, 100);
    await witness.submit(s.checkpoint());
    const app = await buildWitnessApp(witness);

    const inc = (await app.inject({ url: "/v1/proofs/inclusion?seq=3&size=9" })).json<{
      proof: string[];
    }>();
    const leaf = leafHash(entryLeafData(s.entries[3] as Entry));
    expect(
      verifyInclusion(
        leaf,
        3,
        9,
        inc.proof.map((p) => b64.decode(p)),
        s.tree.root(9),
      ),
    ).toBe(true);

    const con = (await app.inject({ url: "/v1/proofs/consistency?first=5&second=9" })).json<{
      proof: string[];
    }>();
    expect(
      verifyConsistency(
        5,
        9,
        con.proof.map((p) => b64.decode(p)),
        s.tree.root(5),
        s.tree.root(9),
      ),
    ).toBe(true);

    for (const url of [
      "/v1/proofs/inclusion?seq=9&size=9",
      "/v1/proofs/inclusion?seq=0&size=10",
      "/v1/proofs/inclusion?seq=-1&size=3",
      "/v1/proofs/consistency?first=0&second=9",
      "/v1/proofs/consistency?first=9&second=5",
      "/v1/entries?limit=501",
      "/v1/accounts/not-a-ref",
    ]) {
      expect((await app.inject({ url })).statusCode, url).toBe(400);
    }
  });

  it("serves state, checkpoint, entries, proposals, summary, alerts and readiness", async () => {
    const { witness } = await openWitness("regulator");
    const app = await buildWitnessApp(witness);
    expect((await app.inject({ url: "/v1/checkpoint" })).statusCode).toBe(404);
    expect((await app.inject({ url: `/v1/accounts/${ALICE}` })).statusCode).toBe(404);

    const s = new TestSequencer();
    openAccount(s, ALICE, 500_000);
    s.add("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(400_000) },
    });
    await witness.submit(s.checkpoint());

    const state = (await app.inject({ url: "/v1/state" })).json<Record<string, unknown>>();
    expect(state).toMatchObject({
      witnessId: "regulator",
      size: 6,
      status: "OK",
      rootHash: b64.encode(s.tree.root()),
    });
    const cp = (await app.inject({ url: "/v1/checkpoint" })).json<Record<string, unknown>>();
    expect(cp).toMatchObject({ treeSize: 6, committed: false });
    const entries = (await app.inject({ url: "/v1/entries?from=4&limit=10" })).json<{
      entries: Entry[];
    }>();
    expect(entries.entries.map((e) => e.seq)).toEqual([4, 5]);
    const open = (await app.inject({ url: "/v1/proposals?status=OPEN" })).json<{
      proposals: { seq: number; action: { amountPaisa: string } }[];
    }>();
    expect(open.proposals.map((p) => [p.seq, p.action.amountPaisa])).toEqual([[5, "40000000"]]);
    const summary = (await app.inject({ url: "/v1/summary" })).json<Record<string, unknown>>();
    expect(summary).toMatchObject({
      accounts: 1,
      totalBalancesPaisa: "50000000",
      openProposals: 1,
      alerts: 0,
    });
    expect((await app.inject({ url: "/v1/alerts" })).json()).toEqual({ alerts: [] });
    expect((await app.inject({ url: "/v1/health/ready" })).json()).toEqual({ ok: true });
  });
});

describe("gossip (step 3.5)", () => {
  it("merges peer cosignatures until the checkpoint is committed", async () => {
    const reg = (await openWitness("regulator")).witness;
    const aud = (await openWitness("auditor")).witness;
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const batch = s.checkpoint();
    await reg.submit(batch);
    await aud.submit(batch);
    expect(reg.latestCheckpoint()?.committed).toBe(false);
    await reg.observePeer("auditor", aud.latestCheckpoint()?.json);
    expect(reg.latestCheckpoint()?.committed).toBe(true);
    expect(reg.latestCommitted()?.treeSize).toBe(5);
  });

  it("detects equivocation (a forked history) and stores both checkpoints as evidence", async () => {
    const { witness: reg, db } = await openWitness("regulator");
    const aud = (await openWitness("auditor")).witness;
    const honest = new TestSequencer();
    const forked = new TestSequencer();
    openAccount(honest, ALICE, 100);
    openAccount(forked, BOB, 100); // same genesis, different entries
    await reg.submit(honest.checkpoint());
    await aud.submit(forked.checkpoint());

    await reg.observePeer("auditor", aud.latestCheckpoint()?.json);
    expect(reg.currentStatus).toBe("DIVERGED");
    const alerts = await db.pg.query<{
      type: string;
      severity: string;
      evidence: { peerId: string; theirs: { rootHash: string }; mine: { rootHash: string } };
    }>("select type, severity, evidence from alerts");
    expect(alerts.rows).toHaveLength(1);
    const a = alerts.rows[0];
    expect(a).toMatchObject({ type: "EQUIVOCATION", severity: "critical" });
    expect(a?.evidence.peerId).toBe("auditor");
    expect(a?.evidence.theirs.rootHash).toBe(b64.encode(forked.tree.root()));
    expect(a?.evidence.mine.rootHash).toBe(b64.encode(honest.tree.root()));
    // DIVERGED survives a restart.
    expect((await openWitness("regulator", { db })).witness.currentStatus).toBe("DIVERGED");
  });

  it("makes no database calls when a peer's head has not changed", async () => {
    const db = await openPglite();
    const { store, calls } = countingStore(new DrizzleStore(db.db));
    const reg = (await openWitness("regulator", { db, store })).witness;
    const aud = (await openWitness("auditor")).witness;
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const batch = s.checkpoint();
    await reg.submit(batch);
    await aud.submit(batch);
    const head = aud.latestCheckpoint()?.json;

    await reg.observePeer("auditor", head);
    expect(calls.length).toBeGreaterThan(0); // first sight: peer head + cosignatures persisted
    calls.length = 0;
    for (let i = 0; i < 5; i++) await reg.observePeer("auditor", head);
    const auditorUrl = network().witnesses.find((w) => w.id === "auditor")?.url;
    await reg.gossipOnce(async (url) => {
      if (url === auditorUrl) return head;
      throw new Error("federation offline");
    });
    expect(calls).toEqual([]);
  });

  it("raises one LAGGING alert after a peer stays ahead for 5 minutes", async () => {
    const { witness: reg, db } = await openWitness("regulator");
    const aud = (await openWitness("auditor")).witness;
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    await aud.submit(s.checkpoint());
    const head = aud.latestCheckpoint()?.json;
    await reg.observePeer("auditor", head);
    clock.ms += 4 * 60_000;
    await reg.observePeer("auditor", head);
    clock.ms += 60_000;
    await reg.observePeer("auditor", head);
    clock.ms += 60_000;
    await reg.observePeer("auditor", head);
    const rows = await db.pg.query<{ type: string }>("select type from alerts order by id");
    expect(rows.rows.map((r) => r.type)).toEqual(["LAGGING"]);
  });

  it("ignores garbage, unknown peers, itself, and checkpoints not signed by the sequencer", async () => {
    const { witness: reg, db } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const batch = s.checkpoint();
    await reg.submit(batch);
    await reg.observePeer("auditor", { nonsense: true });
    await reg.observePeer("mallory", batch.checkpoint);
    await reg.observePeer("regulator", batch.checkpoint);
    const forged = s.sign(
      5,
      batch.checkpoint.timestamp,
      new Uint8Array(32).fill(1),
      new Uint8Array(32),
    );
    await reg.observePeer("auditor", forged);
    expect(reg.currentStatus).toBe("OK");
    expect((await db.pg.query("select 1 from alerts")).rows).toHaveLength(0);
    await reg.gossipOnce(async () => {
      throw new Error("peer down");
    });
  });
});

describe("pending vetoes and the censorship guard (step 3.6)", () => {
  async function setup(): Promise<{
    reg: Witness;
    s: TestSequencer;
    proposalSeq: number;
    db: Awaited<ReturnType<typeof openWitness>>["db"];
  }> {
    const { witness: reg, db } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 500_000);
    const p = s.add("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(400_000) },
    });
    s.add("manager1", "APPROVE", { proposalSeq: p.seq });
    s.add("board1", "APPROVE", { proposalSeq: p.seq });
    expect((await reg.submit(s.checkpoint())).status).toBe(200);
    return { reg, s, proposalSeq: p.seq, db };
  }

  const veto = (proposalSeq: number, who = P.regulator1) =>
    signedEntry(0, who, "VETO", { proposalSeq, reasonCode: "SUSPICIOUS" }, 500);

  it("rejects a batch that EXECUTEs a proposal whose veto was never sequenced", async () => {
    const { reg, s, proposalSeq, db } = await setup();
    clock.ms += 3600_000;
    const v = veto(proposalSeq);
    expect(await reg.submitVeto({ signed: v.signed, sig: v.sig })).toEqual({
      status: 202,
      body: { status: "pending", proposalSeq },
    });
    // A censoring sequencer drops the veto and executes after the time-lock.
    clock.ms += 86_400_000;
    s.add("teller1", "EXECUTE", { proposalSeq });
    const r = await reg.submit(s.checkpoint());
    expect(r).toEqual({ status: 422, body: { error: "censored-veto", seq: 8, proposalSeq } });
    const alerts = await db.pg.query<{ type: string }>("select type from alerts order by id");
    expect(alerts.rows.map((x) => x.type)).toEqual(["LARGE_WITHDRAWAL_APPROVED", "CENSORED_VETO"]);
    expect(reg.size).toBe(8);
  });

  it("marks the veto sequenced when the sequencer logs it", async () => {
    const { reg, s, proposalSeq, db } = await setup();
    clock.ms += 60_000;
    const v = veto(proposalSeq);
    await reg.submitVeto({ signed: v.signed, sig: v.sig });
    s.addRaw({ ...v, seq: s.nextSeq });
    expect((await reg.submit(s.checkpoint())).status).toBe(200);
    expect(
      (await db.pg.query<{ sequenced: boolean }>("select sequenced from pending_vetoes")).rows,
    ).toEqual([{ sequenced: true }]);
    clock.ms += 10 * 60_000;
    await reg.gossipOnce(async () => {
      throw new Error("offline");
    });
    const alerts = await db.pg.query<{ type: string }>("select type from alerts order by id");
    expect(alerts.rows.map((x) => x.type)).toEqual(["LARGE_WITHDRAWAL_APPROVED"]);
  });

  it("acknowledges a veto that reached it through the ledger first", async () => {
    const { reg, s, proposalSeq, db } = await setup();
    clock.ms += 60_000;
    const v = veto(proposalSeq);
    s.addRaw({ ...v, seq: s.nextSeq });
    expect((await reg.submit(s.checkpoint())).status).toBe(200);
    expect(await reg.submitVeto({ signed: v.signed, sig: v.sig })).toEqual({
      status: 200,
      body: { status: "sequenced", proposalSeq },
    });
    const teller = veto(proposalSeq, P.teller1);
    expect((await reg.submitVeto({ signed: teller.signed, sig: teller.sig })).status).toBe(422);
    expect((await db.pg.query("select 1 from pending_vetoes")).rows).toHaveLength(0);
  });

  it("alerts when a received veto is not sequenced within 2 minutes", async () => {
    const { reg, proposalSeq, db } = await setup();
    const v = veto(proposalSeq);
    await reg.submitVeto({ signed: v.signed, sig: v.sig });
    clock.ms += 119_000;
    await reg.gossipOnce(async () => null);
    clock.ms += 1_000;
    await reg.gossipOnce(async () => null);
    await reg.gossipOnce(async () => null);
    const rows = await db.pg.query<{ type: string }>("select type from alerts order by id");
    expect(rows.rows.map((r) => r.type)).toEqual([
      "LARGE_WITHDRAWAL_APPROVED",
      "VETO_NOT_SEQUENCED",
    ]);
    // Pending vetoes survive a restart.
    const again = (await openWitness("regulator", { db })).witness;
    const dup = await again.submitVeto({ signed: v.signed, sig: v.sig });
    expect(dup.status).toBe(200);
  });

  it("validates vetoes before accepting them", async () => {
    const { reg, s, proposalSeq } = await setup();
    const app = await buildWitnessApp(reg);
    const post = async (payload: Record<string, unknown>) =>
      (await app.inject({ method: "POST", url: "/v1/vetoes", payload })).json<{ error?: string }>();
    const teller = veto(proposalSeq, P.teller1);
    expect((await post({ signed: teller.signed, sig: teller.sig })).error).toBe("forbidden-role");
    const v = veto(proposalSeq);
    expect((await post({ signed: v.signed, sig: veto(proposalSeq, P.auditor1).sig })).error).toBe(
      "bad-signature",
    );
    expect((await post({ signed: { ...v.signed, keyId: "k_nobody" }, sig: v.sig })).error).toBe(
      "unknown-key",
    );
    expect((await post({ signed: { ...v.signed, logId: "other-log" }, sig: v.sig })).error).toBe(
      "wrong-log",
    );
    const notVetoable = veto(1); // the ACCOUNT_OPEN proposal: executed, so not open
    expect((await post({ signed: notVetoable.signed, sig: notVetoable.sig })).error).toBe(
      "not-open",
    );
    expect((await post({ hello: "world" })).error).toBe("bad-request");

    clock.ms += 30_000;
    const small = s.add("teller1", "PROPOSE", {
      action: { type: "WITHDRAWAL", accountRef: ALICE, amountPaisa: npr(1_000) },
    });
    await reg.submit(s.checkpoint());
    const tier1 = veto(small.seq);
    expect((await post({ signed: tier1.signed, sig: tier1.sig })).error).toBe("not-vetoable");

    clock.ms += 86_400_000;
    expect((await post({ signed: v.signed, sig: v.sig })).error).toBe("veto-window-closed");
  });
});
