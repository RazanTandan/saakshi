/** Witness database (Spec 04 §2). One database per witness. */
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/** bytea <-> Uint8Array (node-postgres returns Buffer, a Uint8Array subclass; normalized). */
const bytea = customType<{ data: Uint8Array; driverData: Uint8Array }>({
  dataType: () => "bytea",
  toDriver: (value) => value,
  fromDriver: (value) => new Uint8Array(value),
});

const seq = (name: string) => bigint(name, { mode: "number" });

export const entries = pgTable("entries", {
  seq: seq("seq").primaryKey(),
  entryJcs: text("entry_jcs").notNull(),
  leafHash: bytea("leaf_hash").notNull(),
  /** Size of the first checkpoint that included the entry (its timestamp is ctx.now). */
  checkpointSize: seq("checkpoint_size").notNull(),
});

export const accountIndex = pgTable(
  "account_index",
  {
    accountRef: text("account_ref").notNull(),
    seq: seq("seq").notNull(),
  },
  (t) => [primaryKey({ columns: [t.accountRef, t.seq] })],
);

export const checkpoints = pgTable("checkpoints", {
  treeSize: seq("tree_size").primaryKey(),
  rootHash: bytea("root_hash").notNull(),
  timestamp: timestamp("timestamp", { withTimezone: true, mode: "date", precision: 3 }).notNull(),
  sequencerSig: text("sequencer_sig").notNull(),
  myCosignature: jsonb("my_cosignature"),
  allCosignatures: jsonb("all_cosignatures")
    .notNull()
    .default(sql`'[]'::jsonb`),
  committed: boolean("committed").notNull().default(false),
});

export const pendingVetoes = pgTable("pending_vetoes", {
  proposalSeq: seq("proposal_seq").primaryKey(),
  entryJson: jsonb("entry_json").notNull(),
  receivedAt: timestamp("received_at", {
    withTimezone: true,
    mode: "date",
    precision: 3,
  }).notNull(),
  sequenced: boolean("sequenced").notNull().default(false),
});

export const alerts = pgTable(
  "alerts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type").notNull(),
    severity: text("severity").notNull(),
    evidence: jsonb("evidence").notNull(),
    at: timestamp("at", { withTimezone: true, mode: "date", precision: 3 }).notNull().defaultNow(),
    acknowledged: boolean("acknowledged").notNull().default(false),
  },
  (t) => [check("alerts_severity", sql`${t.severity} in ('info', 'warning', 'critical')`)],
);

export const peerHeads = pgTable("peer_heads", {
  peerId: text("peer_id").primaryKey(),
  treeSize: seq("tree_size"),
  rootHash: bytea("root_hash"),
  checkpoint: jsonb("checkpoint"),
  seenAt: timestamp("seen_at", { withTimezone: true, mode: "date", precision: 3 }),
});

export const witnessMeta = pgTable(
  "witness_meta",
  {
    id: integer("id").primaryKey(),
    witnessId: text("witness_id").notNull(),
    genesisHash: bytea("genesis_hash"),
    status: text("status").notNull(),
  },
  (t) => [check("witness_meta_singleton", sql`${t.id} = 1`)],
);
