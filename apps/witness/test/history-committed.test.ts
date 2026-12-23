import { beforeEach, describe, expect, it } from "vitest";
import { buildWitnessApp } from "../src/app.ts";
import { acct, clock, HASH, npr, openWitness, T0, TestSequencer } from "./kit.ts";

beforeEach(() => {
  clock.ms = T0;
});

const ALICE = acct("alice");

function openAccount(s: TestSequencer, ref: string, rupees: number): void {
  const p = s.add("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH },
  });
  s.add("manager1", "APPROVE", { proposalSeq: p.seq });
  s.add("teller1", "EXECUTE", { proposalSeq: p.seq });
  s.add("teller1", "DEPOSIT", { accountRef: ref, amountPaisa: npr(rupees), channel: "COUNTER" });
}

/** A checkpoint at T0 the witness never saw, then a fresh one 15 minutes later. */
function missedThenFresh(): {
  s: TestSequencer;
  missed: ReturnType<TestSequencer["checkpoint"]>;
  fresh: ReturnType<TestSequencer["checkpoint"]>;
} {
  const s = new TestSequencer();
  openAccount(s, ALICE, 100);
  const missed = s.checkpoint();
  clock.ms += 15 * 60_000; // longer than maxSignLagSec (600 s)
  s.add("teller1", "DEPOSIT", { accountRef: ALICE, amountPaisa: npr(5), channel: "COUNTER" });
  const fresh = s.checkpoint();
  return { s, missed, fresh };
}

describe("intermediate checkpoints (ADR-0011)", () => {
  it("without history, a witness that missed a checkpoint wrongly rejects valid entries", async () => {
    const { witness } = await openWitness("regulator");
    const { missed, fresh } = missedThenFresh();
    const r = await witness.submit({
      checkpoint: fresh.checkpoint,
      entries: [...missed.entries, ...fresh.entries],
    });
    expect(r).toMatchObject({
      status: 422,
      body: { error: "rule-violation", code: "stale-or-future" },
    });
  });

  it("with history, each entry is judged at the time of the checkpoint that sealed it", async () => {
    const { witness, db } = await openWitness("regulator");
    const { s, missed, fresh } = missedThenFresh();
    const r = await witness.submit({
      checkpoint: fresh.checkpoint,
      history: [missed.checkpoint],
      entries: [...missed.entries, ...fresh.entries],
    });
    expect(r.status).toBe(200);
    expect(witness.size).toBe(6);
    const rows = await db.pg.query<{ seq: number; checkpoint_size: string | number }>(
      "select seq, checkpoint_size from entries order by seq",
    );
    expect(rows.rows.map((x) => Number(x.checkpoint_size))).toEqual([5, 5, 5, 5, 5, 6]);
    // Same state as a sequencer that applied the same entries at the same times.
    expect(witness.getState()["stateHash"]).toBe(s.stateHash());
    // A restart replays with the same times.
    const again = (await openWitness("regulator", { db })).witness;
    expect(again.getState()["stateHash"]).toBe(s.stateHash());
  });

  it("rejects history that is out of range, out of order in time, forged or inconsistent", async () => {
    const { witness } = await openWitness("regulator");
    const { s, missed, fresh } = missedThenFresh();
    const entries = [...missed.entries, ...fresh.entries];
    const send = (history: unknown) =>
      witness.submit({ checkpoint: fresh.checkpoint, history, entries });

    expect((await send("nope")).status).toBe(400);
    expect((await send([{ junk: true }])).status).toBe(400);
    expect((await send([fresh.checkpoint])).body).toMatchObject({ error: "bad-range", size: 0 });
    const later = s.sign(5, new Date(T0 + 16 * 60_000).toISOString());
    expect((await send([later])).body).toMatchObject({ error: "bad-timestamp" });
    const forged = s.sign(5, missed.checkpoint.timestamp, new Uint8Array(32).fill(7));
    expect((await send([forged])).body).toMatchObject({ error: "bad-sequencer-sig" });
    const wrongRoot = s.sign(5, missed.checkpoint.timestamp, undefined, new Uint8Array(32));
    expect((await send([wrongRoot])).body).toMatchObject({ error: "inconsistent-tree" });
    expect(witness.size).toBe(0);
  });
});

describe("catching up (ADR-0011)", () => {
  it("accepts a checkpoint sealed long ago when the witness comes back", async () => {
    const { witness } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const old = s.checkpoint();
    clock.ms += 3 * 3600_000; // offline for 3 hours
    expect((await witness.submit(old)).status).toBe(200);
  });

  it("still refuses future-dated checkpoints", async () => {
    const { witness } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const ahead = s.checkpoint({ at: clock.ms + 121_000 });
    expect((await witness.submit(ahead)).body).toMatchObject({ error: "bad-timestamp" });
  });
});

describe("POST /v1/committed", () => {
  it("accepts a quorum-cosigned checkpoint from the sequencer and marks it committed", async () => {
    const reg = (await openWitness("regulator")).witness;
    const aud = (await openWitness("auditor")).witness;
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const batch = s.checkpoint();
    const c1 = (await reg.submit(batch)).body["cosignature"];
    const c2 = (await aud.submit(batch)).body["cosignature"];
    const app = await buildWitnessApp(reg);
    const post = (payload: Record<string, unknown>) =>
      app.inject({ method: "POST", url: "/v1/committed", payload });

    // Garbage, other logs, forged signatures and unknown sizes change nothing.
    expect((await post({ junk: 1 })).statusCode).toBe(400);
    expect((await post({ ...batch.checkpoint, logId: "other" })).statusCode).toBe(400);
    const forged = s.sign(5, batch.checkpoint.timestamp, new Uint8Array(32).fill(3));
    expect((await post({ ...forged })).statusCode).toBe(401);
    clock.ms += 1000;
    s.add("teller1", "DEPOSIT", { accountRef: ALICE, amountPaisa: npr(1), channel: "COUNTER" });
    const ahead = s.checkpoint().checkpoint;
    expect((await post({ ...ahead })).json()).toEqual({ error: "unknown-checkpoint", size: 5 });
    // A fake cosignature does not count.
    const fake = {
      witnessId: "federation",
      cosignedAt: batch.checkpoint.timestamp,
      sig: "A".repeat(86),
    };
    expect((await post({ ...batch.checkpoint, cosignatures: [fake] })).json()).toEqual({
      committed: false,
    });

    const res = await post({ ...batch.checkpoint, cosignatures: [c1, c2] });
    expect(res.json()).toEqual({ committed: true });
    expect(reg.latestCheckpoint()?.committed).toBe(true);
  });

  it("treats a different root at a known size as equivocation", async () => {
    const { witness: reg } = await openWitness("regulator");
    const s = new TestSequencer();
    openAccount(s, ALICE, 100);
    const batch = s.checkpoint();
    await reg.submit(batch);
    const other = s.sign(5, batch.checkpoint.timestamp, undefined, new Uint8Array(32).fill(9));
    expect((await reg.receiveCommitted(other)).body).toMatchObject({ error: "equivocation" });
    expect(reg.currentStatus).toBe("DIVERGED");
  });
});
