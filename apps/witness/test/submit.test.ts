import { beforeEach, describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { stateHash } from "@saakshi/rules";
import { b64, verifyCosignature, signedCheckpointFromJson, type Cosignature } from "@saakshi/tlog";
import { base64urlnopad } from "@scure/base";
import { buildWitnessApp } from "../src/app.ts";
import { StartupError, Witness } from "../src/witness.ts";
import { DrizzleStore } from "../src/store.ts";
import {
  acct,
  clock,
  genesisEntry,
  HASH,
  iso,
  network,
  now,
  npr,
  openPglite,
  openWitness,
  P,
  signedEntry,
  T0,
  TestSequencer,
  WITNESS_SK,
  type TestDb,
} from "./kit.ts";

beforeEach(() => {
  clock.ms = T0;
});

function cosigOf(body: Record<string, unknown>): Cosignature {
  const c = body["cosignature"] as { witnessId: string; cosignedAt: string; sig: string };
  return { ...c, sig: base64urlnopad.decode(c.sig) };
}

/** A sequencer with genesis + an opened account with Rs 10,000. */
function fundedSequencer(): TestSequencer {
  const s = new TestSequencer();
  const p = s.add("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: acct("alice"), kycDocHash: HASH },
  });
  s.add("manager1", "APPROVE", { proposalSeq: p.seq });
  s.add("teller1", "EXECUTE", { proposalSeq: p.seq });
  s.add("teller1", "DEPOSIT", {
    accountRef: acct("alice"),
    amountPaisa: npr(10_000),
    channel: "COUNTER",
  });
  return s;
}

async function counts(
  db: TestDb,
): Promise<{ entries: number; checkpoints: number; alerts: string[] }> {
  const n = async (table: string): Promise<number> =>
    (await db.pg.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0]?.n ?? -1;
  const alerts = await db.pg.query<{ type: string }>("select type from alerts order by id");
  return {
    entries: await n("entries"),
    checkpoints: await n("checkpoints"),
    alerts: alerts.rows.map((r) => r.type),
  };
}

describe("migrations and startup (steps 3.1, 3.2)", () => {
  it("migrates an empty database to the Spec 04 schema", async () => {
    const db = await openPglite();
    const r = await db.pg.query<{ table_name: string }>(
      "select table_name from information_schema.tables where table_schema = 'public' order by 1",
    );
    expect(r.rows.map((x) => x.table_name)).toEqual([
      "account_index",
      "alerts",
      "checkpoints",
      "entries",
      "peer_heads",
      "pending_vetoes",
      "witness_meta",
    ]);
  });

  it("opens a fresh witness and serves liveness without touching the database", async () => {
    const { witness } = await openWitness("regulator");
    expect(witness.size).toBe(0);
    const app = await buildWitnessApp(witness);
    const res = await app.inject({ method: "GET", url: "/v1/health/live" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, witnessId: "regulator" });
  });

  it("restores tree and rules state from the database on restart", async () => {
    const { witness, db } = await openWitness("regulator");
    const s = fundedSequencer();
    expect((await witness.submit(s.checkpoint())).status).toBe(200);
    const again = await openWitness("regulator", { db });
    expect(again.witness.size).toBe(witness.size);
    expect(again.witness.getState()).toEqual(witness.getState());
    expect(stateHash(again.witness.rules)).toBe(stateHash(s.state));
  });

  it("refuses to start on a database that belongs to another witness", async () => {
    const { db } = await openWitness("regulator");
    await expect(openWitness("auditor", { db })).rejects.toMatchObject({
      code: "witness-id-mismatch",
    });
  });

  it("refuses to start with a key that is not the configured one", async () => {
    const db = await openPglite();
    const open = Witness.open({
      network: network(),
      witnessId: "regulator",
      secretKey: WITNESS_SK.auditor,
      store: new DrizzleStore(db.db),
      clock: now,
    });
    await expect(open).rejects.toBeInstanceOf(StartupError);
    await expect(open).rejects.toMatchObject({ code: "bad-config" });
  });

  it("refuses to start when the stored GENESIS does not match the network config", async () => {
    const { witness, db } = await openWitness("regulator");
    expect((await witness.submit(fundedSequencer().checkpoint())).status).toBe(200);
    const otherNet = network(genesisEntry("other"));
    await expect(openWitness("regulator", { db, net: otherNet })).rejects.toMatchObject({
      code: "genesis-mismatch",
    });
  });
});

describe("POST /v1/checkpoints (step 3.3)", () => {
  it("accepts a valid batch and returns a verifiable cosignature; re-submission is idempotent", async () => {
    const { witness, db } = await openWitness("regulator");
    const s = fundedSequencer();
    const batch = s.checkpoint();
    const r = await witness.submit(batch);
    expect(r.status).toBe(200);
    const cosig = cosigOf(r.body);
    const scp = signedCheckpointFromJson(batch.checkpoint);
    expect(verifyCosignature(scp, cosig, ed25519.getPublicKey(WITNESS_SK.regulator))).toBe(true);
    expect(witness.size).toBe(5);
    expect(await counts(db)).toEqual({ entries: 5, checkpoints: 1, alerts: [] });

    clock.ms += 1000;
    const again = await witness.submit(batch);
    expect(again).toEqual(r);
    expect((await counts(db)).entries).toBe(5);
  });

  it("works over HTTP", async () => {
    const { witness } = await openWitness("auditor");
    const app = await buildWitnessApp(witness);
    const res = await app.inject({
      method: "POST",
      url: "/v1/checkpoints",
      payload: fundedSequencer().checkpoint(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("cosignature.witnessId", "auditor");
  });

  it("accepts consecutive batches", async () => {
    const { witness } = await openWitness("regulator");
    const s = fundedSequencer();
    await witness.submit(s.checkpoint());
    clock.ms += 30_000;
    s.add("teller1", "WITHDRAWAL", { accountRef: acct("alice"), amountPaisa: npr(500) });
    expect((await witness.submit(s.checkpoint())).status).toBe(200);
    expect(witness.size).toBe(6);
  });

  // Each rejection path: correct status/code, one alert row, nothing else persisted.
  async function rejected(
    setup: (s: TestSequencer, w: Witness) => Promise<unknown>,
    status: number,
    code: string,
    alert: string,
  ): Promise<void> {
    const { witness, db } = await openWitness("regulator");
    const s = fundedSequencer();
    await witness.submit(s.checkpoint());
    const before = await counts(db);
    const sizeBefore = witness.size;
    const stateBefore = stateHash(witness.rules);
    const payload = await setup(s, witness);
    const r = await witness.submit(payload);
    expect(r.status).toBe(status);
    expect(r.body["error"]).toBe(code);
    const after = await counts(db);
    expect(after.entries).toBe(before.entries);
    expect(after.checkpoints).toBe(before.checkpoints);
    expect(after.alerts).toEqual([...before.alerts, alert]);
    expect(witness.size).toBe(sizeBefore);
    expect(stateHash(witness.rules)).toBe(stateBefore);
  }

  it("1. bad sequencer signature -> 401", async () => {
    await rejected(
      async (s) => {
        clock.ms += 1000;
        s.add("teller1", "DEPOSIT", {
          accountRef: acct("alice"),
          amountPaisa: "100",
          channel: "FIELD",
        });
        const b = s.checkpoint();
        return {
          ...b,
          checkpoint: s.sign(b.checkpoint.treeSize, b.checkpoint.timestamp, WITNESS_SK.auditor),
        };
      },
      401,
      "bad-sequencer-sig",
      "BAD_SEQUENCER_SIG",
    );
  });

  it("2. same size, different root -> 409 equivocation, witness DIVERGED", async () => {
    await rejected(
      async (s) => {
        const fake = new Uint8Array(32).fill(7);
        return { checkpoint: s.sign(s.tree.size, iso(clock.ms), undefined, fake), entries: [] };
      },
      409,
      "equivocation",
      "EQUIVOCATION",
    );
  });

  it("3a. older checkpoint matching history -> 409 stale-checkpoint", async () => {
    await rejected(
      async (s) => ({ checkpoint: s.sign(2, iso(clock.ms)), entries: [] }),
      409,
      "stale-checkpoint",
      "STALE_CHECKPOINT",
    );
  });

  it("3b. older checkpoint contradicting history -> 409 equivocation", async () => {
    await rejected(
      async (s) => ({
        checkpoint: s.sign(2, iso(clock.ms), undefined, new Uint8Array(32)),
        entries: [],
      }),
      409,
      "equivocation",
      "EQUIVOCATION",
    );
  });

  it("4. non-contiguous entries -> 400 bad-range", async () => {
    await rejected(
      async (s) => {
        s.add("teller1", "DEPOSIT", {
          accountRef: acct("alice"),
          amountPaisa: "100",
          channel: "FIELD",
        });
        s.add("teller1", "DEPOSIT", {
          accountRef: acct("alice"),
          amountPaisa: "200",
          channel: "FIELD",
        });
        const b = s.checkpoint();
        return { ...b, entries: b.entries.slice(1) };
      },
      400,
      "bad-range",
      "BAD_RANGE",
    );
  });

  it("5a. timestamp too far ahead of the witness clock -> 422 bad-timestamp", async () => {
    await rejected(
      async (s) => {
        s.add("teller1", "DEPOSIT", {
          accountRef: acct("alice"),
          amountPaisa: "100",
          channel: "FIELD",
        });
        return s.checkpoint({ at: clock.ms + 121_000 });
      },
      422,
      "bad-timestamp",
      "BAD_TIMESTAMP",
    );
  });

  it("5b. timestamp earlier than the last accepted checkpoint -> 422 bad-timestamp", async () => {
    await rejected(
      async (s) => {
        s.add("teller1", "DEPOSIT", {
          accountRef: acct("alice"),
          amountPaisa: "100",
          channel: "FIELD",
        });
        return s.checkpoint({ at: clock.ms - 1 });
      },
      422,
      "bad-timestamp",
      "BAD_TIMESTAMP",
    );
  });

  it("6. entries that do not hash to the signed root -> 409 inconsistent-tree", async () => {
    await rejected(
      async (s) => {
        clock.ms += 1000;
        s.add("teller1", "DEPOSIT", {
          accountRef: acct("alice"),
          amountPaisa: "100",
          channel: "FIELD",
        });
        const b = s.checkpoint();
        const other = signedEntry(
          b.entries[0]?.seq ?? 0,
          P.teller1,
          "DEPOSIT",
          { accountRef: acct("alice"), amountPaisa: "999", channel: "FIELD" },
          999,
        );
        return { ...b, entries: [other] };
      },
      409,
      "inconsistent-tree",
      "INCONSISTENT_TREE",
    );
  });

  it("7. an entry the rules reject -> 422 rule-violation with seq and code", async () => {
    const { witness } = await openWitness("regulator");
    const s = fundedSequencer();
    await witness.submit(s.checkpoint());
    clock.ms += 1000;
    // Overdraft: a compromised sequencer logs it anyway.
    s.addRaw(
      signedEntry(
        s.nextSeq,
        P.teller1,
        "WITHDRAWAL",
        { accountRef: acct("alice"), amountPaisa: npr(20_000) },
        77,
      ),
    );
    const r = await witness.submit(s.checkpoint({ check: false }));
    expect(r).toEqual({
      status: 422,
      body: { error: "rule-violation", seq: 5, code: "insufficient-funds" },
    });
    await rejected(
      async (seq) => {
        clock.ms += 1000;
        seq.addRaw(
          signedEntry(
            seq.nextSeq,
            P.teller1,
            "WITHDRAWAL",
            { accountRef: acct("alice"), amountPaisa: npr(11_000) },
            78,
          ),
        );
        return seq.checkpoint({ check: false });
      },
      422,
      "rule-violation",
      "RULE_VIOLATION",
    );
  });

  it("rejects a first batch whose GENESIS is not the pinned one", async () => {
    const { witness, db } = await openWitness("regulator");
    const s = new TestSequencer(genesisEntry("other"));
    const r = await witness.submit(s.checkpoint());
    expect(r).toEqual({
      status: 422,
      body: { error: "rule-violation", seq: 0, code: "genesis-mismatch" },
    });
    expect((await counts(db)).entries).toBe(0);
  });

  it("rejects malformed requests and other logs", async () => {
    const { witness } = await openWitness("regulator");
    expect((await witness.submit(null)).status).toBe(400);
    expect((await witness.submit({ checkpoint: {}, entries: [] })).status).toBe(400);
    const b = fundedSequencer().checkpoint();
    expect((await witness.submit({ ...b, entries: "x" })).status).toBe(400);
    const r = await witness.submit({ ...b, checkpoint: { ...b.checkpoint, logId: "other-log" } });
    expect(r).toEqual({ status: 400, body: { error: "wrong-log" } });
  });

  it("collects peer cosignatures into a committed checkpoint", async () => {
    const reg = await openWitness("regulator");
    const aud = await openWitness("auditor");
    const s = fundedSequencer();
    const batch = s.checkpoint();
    const r1 = await reg.witness.submit(batch);
    expect(reg.witness.latestCheckpoint()?.committed).toBe(false);
    // The sequencer forwards the regulator's cosignature along with the batch to the auditor.
    const withCosig = {
      ...batch,
      checkpoint: { ...batch.checkpoint, cosignatures: [r1.body["cosignature"]] },
    };
    await aud.witness.submit(withCosig);
    expect(aud.witness.latestCheckpoint()?.committed).toBe(true);
    expect(aud.witness.latestCheckpoint()?.json.rootHash).toBe(b64.encode(s.tree.root()));
  });
});
