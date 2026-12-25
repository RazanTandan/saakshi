/**
 * What an attacker who owns the coop's server can do beyond the API: run SQL on the sequencer's
 * database, and sign checkpoints with the sequencer's secret key (it lives on that server). A
 * competent attacker covers their tracks: after editing entries they recompute leaf hashes and
 * checkpoint roots and re-sign every checkpoint, so nothing in the database is inconsistent with
 * itself. What they cannot do is sign as a staff member or as a witness they do not control.
 */
import { entryLeafData, type Entry } from "@saakshi/shared";
import {
  cosignCheckpoint,
  leafHash,
  MerkleTree,
  signCheckpoint,
  signedCheckpointToJson,
  type Checkpoint,
  type Hash,
  type SignedCheckpointJson,
} from "@saakshi/tlog";
import type { Reply } from "@saakshi/api";
import { clock, LOG_ID, SEQUENCER_SK, WITNESS_SK } from "@saakshi/witness/test-kit";
import type { Lab, WitnessId } from "./lab.ts";

const iso = (ms: number): string => new Date(ms).toISOString();
const text = (e: Entry): string => new TextDecoder().decode(entryLeafData(e));
const field = (body: unknown, key: string): unknown =>
  typeof body === "object" && body !== null ? (body as Record<string, unknown>)[key] : undefined;

export interface ForgedBatch {
  checkpoint: SignedCheckpointJson;
  entries: Entry[];
}

/**
 * Builds checkpoints over the committed log plus entries of the attacker's choosing, signed with
 * the real sequencer key: the attacker sends them straight to witnesses, bypassing the
 * sequencer's own rule checks.
 */
export class Forger {
  readonly leaves: readonly Hash[];

  constructor(base: readonly Entry[]) {
    this.leaves = base.map((e) => leafHash(entryLeafData(e)));
  }

  get size(): number {
    return this.leaves.length;
  }

  /** Over everything the lab's sequencer has committed. */
  static over(lab: Lab): Forger {
    return new Forger(lab.seq.entryRange(0, lab.seq.committed));
  }

  /** Numbers `entries` after the base and signs a checkpoint covering them (base unchanged). */
  batch(
    entries: readonly Entry[],
    opts: { at?: number; cosigners?: WitnessId[] } = {},
  ): ForgedBatch {
    const tree = MerkleTree.fromLeafHashes(this.leaves);
    const numbered = entries.map((e, i) => ({ ...e, seq: this.size + i }));
    for (const e of numbered) tree.append(leafHash(entryLeafData(e)));
    const at = iso(opts.at ?? clock.ms);
    const cp: Checkpoint = {
      logId: LOG_ID,
      treeSize: tree.size,
      rootHash: tree.root(),
      timestamp: at,
    };
    return {
      checkpoint: signedCheckpointToJson({
        ...cp,
        sequencerSig: signCheckpoint(cp, SEQUENCER_SK),
        cosignatures: (opts.cosigners ?? []).map((id) =>
          cosignCheckpoint(cp, id, at, WITNESS_SK[id]),
        ),
      }),
      entries: numbered,
    };
  }

  /** Sends a forged batch to each listed witness, as the sequencer would. */
  static async push(
    lab: Lab,
    ids: readonly WitnessId[],
    b: ForgedBatch,
  ): Promise<Record<string, Reply>> {
    const out: Record<string, Reply> = {};
    for (const id of ids) out[id] = await lab.witnesses[id].submit(JSON.parse(JSON.stringify(b)));
    return out;
  }
}

/** Raw SQL on the sequencer's database, as its administrator. */
export function sql(lab: Lab, query: string, params: unknown[] = []): Promise<unknown> {
  return lab.seqDb.pg.query(query, params);
}

/** The sequencer's stored log, parsed (what an admin reads before editing it). */
export async function storedEntries(lab: Lab): Promise<Entry[]> {
  const r = await lab.seqDb.pg.query<{ entry_jcs: string }>(
    "select entry_jcs from log_entries order by seq",
  );
  return r.rows.map((row) => JSON.parse(row.entry_jcs) as Entry);
}

/**
 * Replaces the sequencer's stored log with `entries` (renumbered from 0) and covers the tracks:
 * leaf hashes recomputed, every checkpoint's root recomputed and re-signed with the sequencer key
 * (checkpoints past the new end are dropped, one is added at the new end if missing), and all
 * of it marked committed. The database is then
 * self-consistent; only signatures the attacker cannot make (staff, witnesses) are left stale.
 */
export async function rewriteLog(lab: Lab, entries: readonly Entry[]): Promise<void> {
  const pg = lab.seqDb.pg;
  const rows = entries.map((e, seq) => ({ ...e, seq }));
  const leaves: Hash[] = rows.map((e) => leafHash(entryLeafData(e)));
  const tree = MerkleTree.fromLeafHashes(leaves);
  await pg.transaction(async (tx) => {
    // The append-only triggers (migration 0001) stop a plain UPDATE/DELETE of committed rows;
    // a database superuser switches them off for the session.
    await tx.query("set local session_replication_role = replica");
    await tx.query("delete from log_entries");
    for (const [i, e] of rows.entries()) {
      const accountRef = field(e.signed.body, "accountRef");
      const proposalSeq = field(e.signed.body, "proposalSeq");
      await tx.query(
        `insert into log_entries (seq, entry_jcs, leaf_hash, kind, intent_id, key_id, account_ref, proposal_seq)
         values ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          e.seq,
          text(e),
          leaves[i],
          e.signed.kind,
          e.signed.intentId,
          e.signed.keyId,
          typeof accountRef === "string" ? accountRef : null,
          typeof proposalSeq === "number" ? proposalSeq : null,
        ],
      );
    }
    await tx.query("delete from checkpoints where tree_size > $1", [tree.size]);
    const cps = await tx.query<{ tree_size: number; timestamp: Date }>(
      "select tree_size, timestamp from checkpoints",
    );
    for (const c of cps.rows) {
      const cp: Checkpoint = {
        logId: LOG_ID,
        treeSize: c.tree_size,
        rootHash: tree.root(c.tree_size),
        timestamp: iso(c.timestamp.getTime()),
      };
      const sig = signedCheckpointToJson({
        ...cp,
        sequencerSig: signCheckpoint(cp, SEQUENCER_SK),
        cosignatures: [],
      });
      await tx.query(
        "update checkpoints set root_hash = $1, sequencer_sig = $2 where tree_size = $3",
        [cp.rootHash, sig.sequencerSig, c.tree_size],
      );
    }
    // Seal and mark committed up to the new end, so the edited history looks fully committed.
    const top = await tx.query<{ n: number | null }>("select max(tree_size) as n from checkpoints");
    if ((top.rows[0]?.n ?? 0) < tree.size) {
      const cp: Checkpoint = {
        logId: LOG_ID,
        treeSize: tree.size,
        rootHash: tree.root(),
        timestamp: iso(clock.ms),
      };
      await tx.query(
        "insert into checkpoints (tree_size, root_hash, timestamp, sequencer_sig, committed) values ($1, $2, $3, $4, true)",
        [
          tree.size,
          cp.rootHash,
          new Date(clock.ms),
          signedCheckpointToJson({
            ...cp,
            sequencerSig: signCheckpoint(cp, SEQUENCER_SK),
            cosignatures: [],
          }).sequencerSig,
        ],
      );
    }
    await tx.query("update checkpoints set committed = true");
    await tx.query("update log_meta set committed_size = $1", [tree.size]);
  });
}
