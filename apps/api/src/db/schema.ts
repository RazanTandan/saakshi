/** Sequencer database (Spec 04 §1). Holds PII; no other service reads it. */
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  customType,
  date,
  integer,
  jsonb,
  pgTable,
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
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date", precision: 3 });

// ---------------------------------------------------------------------------
// Identity and PII (off-log)

export const staff = pgTable(
  "staff",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash").notNull(),
    displayName: text("display_name").notNull(),
    role: text("role").notNull(),
    orgId: text("org_id").notNull().default("COOP"),
    branchId: text("branch_id"),
    personId: text("person_id").notNull(),
    /** Bound when the GOV_ADD_KEY for this person executes on the log. */
    keyId: text("key_id").unique(),
    publicKey: text("public_key"),
    /** Submitted via POST /staff/me/key, awaiting a GOV_ADD_KEY proposal. */
    pendingPublicKey: text("pending_public_key"),
    status: text("status").notNull().default("ACTIVE"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [check("staff_role", sql`${t.role} in ('TELLER', 'MANAGER', 'BOARD')`)],
);

export const sessions = pgTable("sessions", {
  /** SHA-256 (hex) of the cookie token; the token itself is never stored. */
  id: text("id").primaryKey(),
  staffId: text("staff_id")
    .notNull()
    .references(() => staff.id),
  csrfToken: text("csrf_token").notNull(),
  expiresAt: ts("expires_at").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
  ip: text("ip"),
  userAgent: text("user_agent"),
});

export const members = pgTable("members", {
  id: text("id").primaryKey(),
  memberNo: text("member_no").notNull().unique(),
  fullName: text("full_name").notNull(),
  fullNameNe: text("full_name_ne"),
  nidEnc: bytea("nid_enc").notNull(),
  /** HMAC-SHA256(nid): uniqueness without storing the plaintext (one NID, one member). */
  nidHmac: bytea("nid_hmac").notNull().unique(),
  phoneEnc: bytea("phone_enc"),
  address: text("address"),
  dob: date("dob", { mode: "string" }),
  kycDocHash: text("kyc_doc_hash").notNull(),
  accountRef: text("account_ref").notNull().unique(),
  status: text("status").notNull().default("PENDING"),
  createdBy: text("created_by")
    .notNull()
    .references(() => staff.id),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const kycFiles = pgTable("kyc_files", {
  id: text("id").primaryKey(),
  memberId: text("member_id")
    .notNull()
    .references(() => members.id),
  sha256: text("sha256").notNull(),
  mime: text("mime").notNull(),
  bytesEnc: bytea("bytes_enc").notNull(),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const relatedParties = pgTable("related_parties", {
  id: text("id").primaryKey(),
  insiderStaffId: text("insider_staff_id")
    .notNull()
    .references(() => staff.id),
  memberId: text("member_id")
    .notNull()
    .references(() => members.id),
  relationship: text("relationship").notNull(),
  declaredAt: ts("declared_at").notNull().defaultNow(),
  declaredBy: text("declared_by")
    .notNull()
    .references(() => staff.id),
});

export const piiAccessLog = pgTable("pii_access_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  staffId: text("staff_id").notNull(),
  memberId: text("member_id").notNull(),
  action: text("action").notNull(),
  at: ts("at").notNull().defaultNow(),
});

// ---------------------------------------------------------------------------
// Log (the sequencer's copy). Rows at seq >= committed_size are the uncommitted tail.

export const logEntries = pgTable("log_entries", {
  seq: seq("seq").primaryKey(),
  /** Exact canonical bytes (UTF-8): the source of truth for hashing. */
  entryJcs: text("entry_jcs").notNull(),
  leafHash: bytea("leaf_hash").notNull(),
  kind: text("kind").notNull(),
  intentId: text("intent_id").notNull().unique(),
  keyId: text("key_id").notNull(),
  accountRef: text("account_ref"),
  proposalSeq: seq("proposal_seq"),
  createdAt: ts("created_at").notNull().defaultNow(),
});

export const logMeta = pgTable(
  "log_meta",
  {
    id: integer("id").primaryKey(),
    logId: text("log_id").notNull(),
    committedSize: seq("committed_size").notNull().default(0),
  },
  (t) => [check("log_meta_singleton", sql`${t.id} = 1`)],
);

export const checkpoints = pgTable("checkpoints", {
  treeSize: seq("tree_size").primaryKey(),
  rootHash: bytea("root_hash").notNull(),
  timestamp: ts("timestamp").notNull(),
  sequencerSig: text("sequencer_sig").notNull(),
  cosignatures: jsonb("cosignatures")
    .notNull()
    .default(sql`'[]'::jsonb`),
  committed: boolean("committed").notNull().default(false),
});

export const intents = pgTable(
  "intents",
  {
    intentId: text("intent_id").primaryKey(),
    status: text("status").notNull(),
    seq: seq("seq"),
    keyId: text("key_id").notNull(),
    rejectCode: text("reject_code"),
    rejectDetail: jsonb("reject_detail"),
    submittedAt: ts("submitted_at").notNull().defaultNow(),
  },
  (t) => [check("intents_status", sql`${t.status} in ('pending', 'committed', 'rejected')`)],
);

export const witnessStatus = pgTable("witness_status", {
  witnessId: text("witness_id").primaryKey(),
  lastSize: seq("last_size"),
  lastRoot: bytea("last_root"),
  lastSeen: ts("last_seen"),
  status: text("status"),
  lastError: jsonb("last_error"),
});
