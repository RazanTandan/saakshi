/**
 * What a restart may and may not take on trust (ADR-0019). The attacker here owns the coop's
 * database AND the sequencer key: they rewrite an entry, recompute every hash and root, and
 * re-sign every checkpoint. Only the witnesses' keys are out of reach, unless a test says so.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { stateHash } from "@saakshi/rules";
import { entryLeafData, jcs, type Entry } from "@saakshi/shared";
import { b64url, cosignCheckpoint, leafHash, MerkleTree, signCheckpoint } from "@saakshi/tlog";
import { LOG_ID, SEQUENCER_SK, WITNESS_SK, type WitnessId } from "@saakshi/witness/test-kit";
import { acct, clock, HASH, npr, openNet, resetClock, type Net } from "./kit.ts";

beforeEach(resetClock);

const ALICE = acct("alice");
/** The deposit that `funded()` makes; the attacker's target. */
const DEPOSIT = 4;

/** Three committed checkpoints (sizes 1, 5, 6): GENESIS, Alice's account, one more deposit. */
async function funded(): Promise<Net> {
  const net = await openNet();
  await net.seq.tick();
  const ok = async (...args: Parameters<Net["submit"]>) => {
    const r = await net.submit(...args);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    return r.body["seq"] as number;
  };
  const proposalSeq = await ok("teller1", "PROPOSE", {
    action: { type: "ACCOUNT_OPEN", accountRef: ALICE, kycDocHash: HASH },
  });
  await ok("manager1", "APPROVE", { proposalSeq });
  await ok("teller1", "EXECUTE", { proposalSeq });
  const deposit = { accountRef: ALICE, amountPaisa: npr(5000), channel: "COUNTER" };
  expect(await ok("teller1", "DEPOSIT", deposit)).toBe(DEPOSIT);
  clock.ms += 1000;
  await net.seq.tick();
  await ok("teller1", "DEPOSIT", { ...deposit, amountPaisa: npr(10) });
  clock.ms += 1000;
  await net.seq.tick();
  expect(net.seq.committed).toBe(6);
  return net;
}

interface Rewrite {
  seq: number;
  change: (e: Entry) => void;
  /** Whose cosignatures the rewritten checkpoints get. Omitted: the old ones stay in place. */
  cosigners?: [name: string, key: Uint8Array][];
}

async function rewrite(net: Net, { seq, change, cosigners }: Rewrite): Promise<void> {
  const { pg } = net.db;
  await pg.exec(`alter table log_entries disable trigger all;
                 alter table checkpoints disable trigger all;`);
  const rows = await pg.query<{ entry_jcs: string }>(
    "select entry_jcs from log_entries order by seq",
  );
  const tree = new MerkleTree();
  for (const [i, row] of rows.rows.entries()) {
    const e = JSON.parse(row.entry_jcs) as Entry;
    if (i === seq) change(e);
    const leaf = leafHash(entryLeafData(e));
    tree.append(leaf);
    await pg.query("update log_entries set entry_jcs = $1, leaf_hash = $2 where seq = $3", [
      jcs({ seq: e.seq, signed: e.signed, sig: e.sig }),
      leaf,
      i,
    ]);
  }
  const cps = await pg.query<{ tree_size: number; timestamp: Date }>(
    "select tree_size, timestamp from checkpoints where tree_size > $1",
    [seq],
  );
  for (const c of cps.rows) {
    const size = c.tree_size;
    const timestamp = c.timestamp.toISOString();
    const cp = { logId: LOG_ID, treeSize: size, rootHash: tree.root(size), timestamp };
    await pg.query(
      "update checkpoints set root_hash = $1, sequencer_sig = $2, committed = true where tree_size = $3",
      [cp.rootHash, b64url.encode(signCheckpoint(cp, SEQUENCER_SK)), size],
    );
    if (cosigners === undefined) continue;
    const cosigs = cosigners.map(([name, key]) => {
      const s = cosignCheckpoint(cp, name, timestamp, key);
      return { ...s, sig: b64url.encode(s.sig) };
    });
    await pg.query("update checkpoints set cosignatures = $1 where tree_size = $2", [
      JSON.stringify(cosigs),
      size,
    ]);
  }
}

const inflate = (e: Entry): void => {
  (e.signed.body as Record<string, unknown>)["amountPaisa"] = npr(900_000);
};
const real = (id: WitnessId): [string, Uint8Array] => [id, WITNESS_SK[id]];

describe("sequencer restart: what the witnesses' cosignatures vouch for", () => {
  it("rebuilds exactly the same state", async () => {
    const net = await funded();
    const before = stateHash(net.seq.state);
    const again = await net.reopen();
    expect(again.committed).toBe(6);
    expect(stateHash(again.state)).toBe(before);
  });

  const refused: [string, Rewrite["cosigners"]][] = [
    ["the old cosignatures left in place", undefined],
    ["no cosignatures at all", []],
    ["one stolen witness key", [real("regulator")]],
    ["one stolen witness key, listed twice", [real("regulator"), real("regulator")]],
    [
      "cosignatures made with the attacker's own key",
      [
        ["regulator", SEQUENCER_SK],
        ["auditor", SEQUENCER_SK],
        ["federation", SEQUENCER_SK],
      ],
    ],
    [
      "one stolen key and an unknown witness",
      [real("regulator"), ["friendly-bank", WITNESS_SK.auditor]],
    ],
  ];
  for (const [what, cosigners] of refused) {
    it(`refuses a rewritten entry with ${what}`, async () => {
      const net = await funded();
      const change = { seq: DEPOSIT, change: inflate };
      await rewrite(net, cosigners === undefined ? change : { ...change, cosigners });
      await expect(net.reopen()).rejects.toMatchObject({
        code: "corrupt-log",
        message: expect.stringContaining(
          `stored seq ${String(DEPOSIT)} rejected: bad-signature`,
        ) as string,
      });
    });
  }

  it("refuses an edited entry whose hashes were not recomputed", async () => {
    const net = await funded();
    await net.db.pg.exec(`alter table log_entries disable trigger all;
      update log_entries set entry_jcs = replace(entry_jcs, '"500000"', '"90000000"') where seq = 4`);
    await expect(net.reopen()).rejects.toMatchObject({
      code: "corrupt-log",
      message: expect.stringContaining("leaf hash mismatch at seq 4") as string,
    });
  });

  it("still checks signatures on entries after the last witnessed checkpoint", async () => {
    const net = await funded();
    for (const c of Object.values(net.clients)) c.down = true;
    const deposit = { accountRef: ALICE, amountPaisa: npr(20), channel: "COUNTER" };
    expect((await net.submit("teller1", "DEPOSIT", deposit)).status).toBe(202);
    clock.ms += 1000;
    await net.seq.tick(); // sealed by the sequencer, seen by no witness
    expect(net.seq.committed).toBe(6);
    await rewrite(net, { seq: 6, change: inflate });
    await expect(net.reopen()).rejects.toMatchObject({
      message: expect.stringContaining("stored seq 6 rejected: bad-signature") as string,
    });
  });

  // The boundary itself: two colluding witnesses can already commit anything they like to this
  // log. This also shows that the shortcut is really taken.
  it("does not repeat the signature check on what a quorum cosigned", async () => {
    const net = await funded();
    const cosigners = [real("regulator"), real("auditor")];
    await rewrite(net, { seq: DEPOSIT, change: inflate, cosigners });
    expect((await net.reopen()).committed).toBe(6);
  });

  it("still applies every other rule to what a quorum cosigned", async () => {
    const net = await funded();
    const cosigners = [real("regulator"), real("auditor")];
    const change = (e: Entry): void => {
      e.signed.keyId = "k_auditor1";
    };
    await rewrite(net, { seq: DEPOSIT, change, cosigners });
    await expect(net.reopen()).rejects.toMatchObject({
      message: expect.stringContaining("stored seq 4 rejected: forbidden-role") as string,
    });
  });
});
