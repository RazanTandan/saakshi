/**
 * Persistence for one witness. The witness core talks only to this interface, so tests can
 * count calls (idle gossip must make none) and swap PGlite for Postgres.
 */
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { schema, type Db } from "./db/index.ts";

export type Severity = "info" | "warning" | "critical";

export interface MetaRow {
  witnessId: string;
  genesisHash: Uint8Array | null;
  status: string;
}

export interface EntryRow {
  seq: number;
  entryJcs: string;
  leafHash: Uint8Array;
  checkpointSize: number;
}

export interface CheckpointRow {
  treeSize: number;
  rootHash: Uint8Array;
  timestamp: Date;
  sequencerSig: string;
  myCosignature: unknown;
  allCosignatures: unknown;
  committed: boolean;
}

export interface PendingVetoRow {
  proposalSeq: number;
  entryJson: unknown;
  receivedAt: Date;
  sequenced: boolean;
}

export interface PeerHeadRow {
  peerId: string;
  treeSize: number | null;
  rootHash: Uint8Array | null;
  checkpoint: unknown;
  seenAt: Date | null;
}

export interface AlertRow {
  id: number;
  type: string;
  severity: string;
  evidence: unknown;
  at: Date;
  acknowledged: boolean;
}

export interface NewAlert {
  type: string;
  severity: Severity;
  evidence: unknown;
}

export interface Batch {
  entries: EntryRow[];
  accountIndex: { accountRef: string; seq: number }[];
  checkpoint: CheckpointRow;
  /** Intermediate sequencer checkpoints that sealed some of the entries (not cosigned). */
  history: CheckpointRow[];
  sequencedVetoes: number[];
  /** Raised by accepted entries, so stored with them: never lost, never raised twice. */
  alerts: NewAlert[];
  genesisHash: Uint8Array | null;
}

export interface Store {
  loadMeta(): Promise<MetaRow | null>;
  insertMeta(meta: MetaRow): Promise<void>;
  setStatus(status: string): Promise<void>;
  loadEntries(): Promise<EntryRow[]>;
  loadCheckpoints(): Promise<CheckpointRow[]>;
  loadPendingVetoes(): Promise<PendingVetoRow[]>;
  loadPeerHeads(): Promise<PeerHeadRow[]>;
  /** Persists a whole accepted batch atomically (one transaction). */
  commitBatch(batch: Batch): Promise<void>;
  updateCosignatures(treeSize: number, all: unknown, committed: boolean): Promise<void>;
  addAlert(type: string, severity: Severity, evidence: unknown): Promise<void>;
  listAlerts(limit: number): Promise<AlertRow[]>;
  countAlerts(): Promise<number>;
  getEntries(from: number, limit: number): Promise<EntryRow[]>;
  getEntriesBySeqs(seqs: number[]): Promise<EntryRow[]>;
  accountSeqs(accountRef: string): Promise<number[]>;
  upsertPeerHead(head: PeerHeadRow): Promise<void>;
  insertPendingVeto(row: PendingVetoRow): Promise<void>;
  ping(): Promise<void>;
}

export class DrizzleStore implements Store {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async loadMeta(): Promise<MetaRow | null> {
    const rows = await this.db
      .select()
      .from(schema.witnessMeta)
      .where(eq(schema.witnessMeta.id, 1));
    const row = rows[0];
    return row === undefined
      ? null
      : { witnessId: row.witnessId, genesisHash: row.genesisHash, status: row.status };
  }

  async insertMeta(meta: MetaRow): Promise<void> {
    await this.db.insert(schema.witnessMeta).values({ id: 1, ...meta });
  }

  async setStatus(status: string): Promise<void> {
    await this.db.update(schema.witnessMeta).set({ status }).where(eq(schema.witnessMeta.id, 1));
  }

  loadEntries(): Promise<EntryRow[]> {
    return this.db.select().from(schema.entries).orderBy(asc(schema.entries.seq));
  }

  loadCheckpoints(): Promise<CheckpointRow[]> {
    return this.db.select().from(schema.checkpoints).orderBy(asc(schema.checkpoints.treeSize));
  }

  loadPendingVetoes(): Promise<PendingVetoRow[]> {
    return this.db.select().from(schema.pendingVetoes);
  }

  loadPeerHeads(): Promise<PeerHeadRow[]> {
    return this.db.select().from(schema.peerHeads);
  }

  async commitBatch(batch: Batch): Promise<void> {
    await this.db.transaction(async (tx) => {
      if (batch.entries.length > 0) await tx.insert(schema.entries).values(batch.entries);
      if (batch.accountIndex.length > 0) {
        await tx.insert(schema.accountIndex).values(batch.accountIndex).onConflictDoNothing();
      }
      await tx.insert(schema.checkpoints).values([...batch.history, batch.checkpoint]);
      if (batch.sequencedVetoes.length > 0) {
        await tx
          .update(schema.pendingVetoes)
          .set({ sequenced: true })
          .where(inArray(schema.pendingVetoes.proposalSeq, batch.sequencedVetoes));
      }
      if (batch.alerts.length > 0) await tx.insert(schema.alerts).values(batch.alerts);
      if (batch.genesisHash !== null) {
        await tx
          .update(schema.witnessMeta)
          .set({ genesisHash: batch.genesisHash })
          .where(eq(schema.witnessMeta.id, 1));
      }
    });
  }

  async updateCosignatures(treeSize: number, all: unknown, committed: boolean): Promise<void> {
    await this.db
      .update(schema.checkpoints)
      .set({ allCosignatures: all, committed })
      .where(eq(schema.checkpoints.treeSize, treeSize));
  }

  async addAlert(type: string, severity: Severity, evidence: unknown): Promise<void> {
    await this.db.insert(schema.alerts).values({ type, severity, evidence });
  }

  listAlerts(limit: number): Promise<AlertRow[]> {
    return this.db.select().from(schema.alerts).orderBy(desc(schema.alerts.id)).limit(limit);
  }

  async countAlerts(): Promise<number> {
    const rows = await this.db.select({ n: sql<number>`count(*)::int` }).from(schema.alerts);
    return rows[0]?.n ?? 0;
  }

  getEntries(from: number, limit: number): Promise<EntryRow[]> {
    return this.db
      .select()
      .from(schema.entries)
      .where(gte(schema.entries.seq, from))
      .orderBy(asc(schema.entries.seq))
      .limit(limit);
  }

  async getEntriesBySeqs(seqs: number[]): Promise<EntryRow[]> {
    if (seqs.length === 0) return [];
    return this.db
      .select()
      .from(schema.entries)
      .where(inArray(schema.entries.seq, seqs))
      .orderBy(asc(schema.entries.seq));
  }

  async accountSeqs(accountRef: string): Promise<number[]> {
    const rows = await this.db
      .select({ seq: schema.accountIndex.seq })
      .from(schema.accountIndex)
      .where(and(eq(schema.accountIndex.accountRef, accountRef)))
      .orderBy(asc(schema.accountIndex.seq));
    return rows.map((r) => r.seq);
  }

  async upsertPeerHead(head: PeerHeadRow): Promise<void> {
    await this.db
      .insert(schema.peerHeads)
      .values(head)
      .onConflictDoUpdate({
        target: schema.peerHeads.peerId,
        set: {
          treeSize: head.treeSize,
          rootHash: head.rootHash,
          checkpoint: head.checkpoint,
          seenAt: head.seenAt,
        },
      });
  }

  async insertPendingVeto(row: PendingVetoRow): Promise<void> {
    await this.db.insert(schema.pendingVetoes).values(row).onConflictDoNothing();
  }

  async ping(): Promise<void> {
    await this.db.execute(sql`select 1`);
  }
}
