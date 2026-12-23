/**
 * Persistence for the sequencer's log (Spec 04 §1). The sequencer core talks only to this
 * interface, so tests can inject failures and count calls.
 */
import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import { schema, type Db } from "./db/index.ts";

export interface LogRow {
  seq: number;
  entryJcs: string;
  leafHash: Uint8Array;
  kind: string;
  intentId: string;
  keyId: string;
  accountRef: string | null;
  proposalSeq: number | null;
}

export interface CheckpointRow {
  treeSize: number;
  rootHash: Uint8Array;
  timestamp: Date;
  sequencerSig: string;
  cosignatures: unknown;
  committed: boolean;
}

export interface IntentRow {
  intentId: string;
  status: "pending" | "committed" | "rejected";
  seq: number | null;
  keyId: string;
  rejectCode: string | null;
  rejectDetail: unknown;
}

export interface Rejection {
  intentId: string;
  keyId: string;
  code: string;
  detail: unknown;
}

export interface WitnessStatusRow {
  witnessId: string;
  lastSize: number | null;
  lastSeen: Date | null;
  status: string;
  lastError: unknown;
}

export interface SequencerStore {
  loadMeta(): Promise<{ logId: string; committedSize: number } | null>;
  insertMeta(logId: string): Promise<void>;
  loadLog(): Promise<LogRow[]>;
  loadCheckpoints(): Promise<CheckpointRow[]>;
  /** A newly accepted entry and its pending intent, atomically. */
  appendEntry(row: LogRow): Promise<void>;
  insertCheckpoint(row: CheckpointRow): Promise<void>;
  updateCosignatures(treeSize: number, cosignatures: unknown): Promise<void>;
  /** Marks a checkpoint committed, advances committed_size and commits the covered intents. */
  commit(treeSize: number, cosignatures: unknown): Promise<void>;
  /**
   * Replaces everything at seq >= fromSeq (all uncommitted) with `rows`, drops uncommitted
   * checkpoints above fromSeq, and records rejections. One transaction.
   */
  replaceTail(fromSeq: number, rows: LogRow[], rejected: Rejection[]): Promise<void>;
  getIntent(intentId: string): Promise<IntentRow | null>;
  upsertWitnessStatus(row: WitnessStatusRow): Promise<void>;
  ping(): Promise<void>;
}

export class DrizzleSequencerStore implements SequencerStore {
  private readonly db: Db;

  constructor(db: Db) {
    this.db = db;
  }

  async loadMeta(): Promise<{ logId: string; committedSize: number } | null> {
    const rows = await this.db.select().from(schema.logMeta).where(eq(schema.logMeta.id, 1));
    const row = rows[0];
    return row === undefined ? null : { logId: row.logId, committedSize: row.committedSize };
  }

  async insertMeta(logId: string): Promise<void> {
    await this.db.insert(schema.logMeta).values({ id: 1, logId, committedSize: 0 });
  }

  async loadLog(): Promise<LogRow[]> {
    return this.db
      .select({
        seq: schema.logEntries.seq,
        entryJcs: schema.logEntries.entryJcs,
        leafHash: schema.logEntries.leafHash,
        kind: schema.logEntries.kind,
        intentId: schema.logEntries.intentId,
        keyId: schema.logEntries.keyId,
        accountRef: schema.logEntries.accountRef,
        proposalSeq: schema.logEntries.proposalSeq,
      })
      .from(schema.logEntries)
      .orderBy(asc(schema.logEntries.seq));
  }

  async loadCheckpoints(): Promise<CheckpointRow[]> {
    return this.db.select().from(schema.checkpoints).orderBy(asc(schema.checkpoints.treeSize));
  }

  async appendEntry(row: LogRow): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.insert(schema.logEntries).values(row);
      await tx
        .insert(schema.intents)
        .values({ intentId: row.intentId, status: "pending", seq: row.seq, keyId: row.keyId });
    });
  }

  async insertCheckpoint(row: CheckpointRow): Promise<void> {
    await this.db.insert(schema.checkpoints).values(row);
  }

  async updateCosignatures(treeSize: number, cosignatures: unknown): Promise<void> {
    await this.db
      .update(schema.checkpoints)
      .set({ cosignatures })
      .where(eq(schema.checkpoints.treeSize, treeSize));
  }

  async commit(treeSize: number, cosignatures: unknown): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(schema.checkpoints)
        .set({ cosignatures, committed: true })
        .where(eq(schema.checkpoints.treeSize, treeSize));
      await tx
        .update(schema.logMeta)
        .set({ committedSize: sql`greatest(${schema.logMeta.committedSize}, ${treeSize})` })
        .where(eq(schema.logMeta.id, 1));
      await tx
        .update(schema.intents)
        .set({ status: "committed" })
        .where(and(eq(schema.intents.status, "pending"), lt(schema.intents.seq, treeSize)));
    });
  }

  async replaceTail(fromSeq: number, rows: LogRow[], rejected: Rejection[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx.delete(schema.logEntries).where(gte(schema.logEntries.seq, fromSeq));
      await tx
        .delete(schema.checkpoints)
        .where(
          and(
            sql`${schema.checkpoints.treeSize} > ${fromSeq}`,
            eq(schema.checkpoints.committed, false),
          ),
        );
      if (rows.length > 0) await tx.insert(schema.logEntries).values(rows);
      for (const r of rows) {
        await tx
          .update(schema.intents)
          .set({ seq: r.seq })
          .where(eq(schema.intents.intentId, r.intentId));
      }
      if (rejected.length > 0) {
        await tx
          .insert(schema.intents)
          .values(
            rejected.map((r) => ({
              intentId: r.intentId,
              status: "rejected",
              seq: null,
              keyId: r.keyId,
              rejectCode: r.code,
              rejectDetail: r.detail,
            })),
          )
          .onConflictDoUpdate({
            target: schema.intents.intentId,
            set: {
              status: "rejected",
              seq: null,
              rejectCode: sql`excluded.reject_code`,
              rejectDetail: sql`excluded.reject_detail`,
            },
          });
      }
    });
  }

  async getIntent(intentId: string): Promise<IntentRow | null> {
    const rows = await this.db
      .select()
      .from(schema.intents)
      .where(eq(schema.intents.intentId, intentId));
    const r = rows[0];
    if (r === undefined) return null;
    return {
      intentId: r.intentId,
      status: r.status as IntentRow["status"],
      seq: r.seq,
      keyId: r.keyId,
      rejectCode: r.rejectCode,
      rejectDetail: r.rejectDetail,
    };
  }

  async upsertWitnessStatus(row: WitnessStatusRow): Promise<void> {
    await this.db
      .insert(schema.witnessStatus)
      .values(row)
      .onConflictDoUpdate({ target: schema.witnessStatus.witnessId, set: row });
  }

  async ping(): Promise<void> {
    await this.db.execute(sql`select 1`);
  }
}
