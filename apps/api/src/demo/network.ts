/**
 * The public demo's identity (ADR-0017). Everything a visitor needs to act as a persona is derived
 * from one secret, DEMO_SEED, so the server can hand out persona key files and rebuild the same
 * people after a restart or a reset. The sequencer and witness keys are NOT derived: they come
 * from their own secrets, as in production, so a visitor holding every persona key still cannot
 * forge a checkpoint or a cosignature.
 *
 * The network config is derived from the log's own GENESIS (witness keys) and the sequencer's
 * public key, so a reset can start a new log without a new config/network.json.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad } from "@scure/base";
import type { NetworkConfig } from "@saakshi/config";
import { DEFAULT_POLICY, type Entry, type PolicyJson } from "@saakshi/shared";
import { eq } from "drizzle-orm";
import pg from "pg";
import { schema, type Db } from "../db/index.ts";
import { networkFromGenesis, signGenesis, type WitnessName } from "../local-network.ts";

/** Time-locks and veto windows in the demo: long enough to try a veto, short enough to watch. */
export const DEMO_TIMELOCK_SEC = 600;

/** DEFAULT_POLICY with every 24-hour time-lock shortened to DEMO_TIMELOCK_SEC. */
export function demoPolicy(): PolicyJson {
  const p = structuredClone(DEFAULT_POLICY);
  for (const tier of p.withdrawalTiers) {
    if (tier.timelockSec !== undefined) tier.timelockSec = DEMO_TIMELOCK_SEC;
  }
  p.loan.flaggedTimelockSec = DEMO_TIMELOCK_SEC;
  p.governance.timelockSec = DEMO_TIMELOCK_SEC;
  return p;
}

const enc = new TextEncoder();
const derive = (seed: Uint8Array, info: string, length: number): Uint8Array =>
  hkdf(sha256, seed, enc.encode("saakshi/demo/v1"), enc.encode(info), length);

/** A persona's Ed25519 secret key. */
export const personaKey = (seed: Uint8Array, personId: string): Uint8Array =>
  derive(seed, `person/${personId}`, 32);

/** The 16-byte secret on demo member card `i` (the same card after every reset). */
export const demoCardSecret = (seed: Uint8Array, i: number): Uint8Array =>
  derive(seed, `card/${String(i)}`, 16);

/** Nepal Standard Time is UTC+05:45 all year (no daylight saving). */
const NPT_OFFSET_MS = (5 * 60 + 45) * 60_000;

/** `saakshi-demo-YYYYMMDD-HHMMSS`, in Nepal time: every reset starts a log with a new id. */
export function demoLogId(now: Date): string {
  const t = new Date(now.getTime() + NPT_OFFSET_MS).toISOString();
  const day = t.slice(0, 10).replaceAll("-", "");
  return `saakshi-demo-${day}-${t.slice(11, 19).replaceAll(":", "")}`;
}

export interface DemoSettings {
  seed: Uint8Array;
  resetToken: string;
  /** Public origin, e.g. https://saakshi.onrender.com (no trailing slash). */
  origin: string;
}

export function newDemoGenesis(
  seed: Uint8Array,
  witnessKeys: Record<WitnessName, Uint8Array>,
  now: Date,
): Entry {
  return signGenesis({
    logId: demoLogId(now),
    now,
    personKey: (id) => personaKey(seed, id),
    witnessKeys,
    policy: demoPolicy(),
  });
}

export function demoNetwork(
  genesis: Entry,
  sequencerSecretKey: Uint8Array,
  origin: string,
): NetworkConfig {
  return networkFromGenesis({
    genesis,
    sequencerPublicKey: ed25519.getPublicKey(sequencerSecretKey),
    witnessUrl: (id) => `${origin}/w/${id}`,
    sequencerUrl: origin,
  });
}

/** Entry 0 of the coop database, or null for a fresh database. */
export async function storedGenesis(db: Db): Promise<Entry | null> {
  const rows = await db
    .select({ entryJcs: schema.logEntries.entryJcs })
    .from(schema.logEntries)
    .where(eq(schema.logEntries.seq, 0))
    .limit(1);
  const row = rows[0];
  return row === undefined ? null : (JSON.parse(row.entryJcs) as Entry);
}

/**
 * Empties one database: every table, trigger function and the migrations journal, so the next
 * start migrates it from scratch. The demo reset only; it needs the database owner (on Neon, the
 * project's owner role owns `public`). Works the same on `pglite:` URLs, which the tests use.
 */
export async function wipeDatabase(url: string): Promise<void> {
  const sql =
    "DROP SCHEMA IF EXISTS drizzle CASCADE; DROP SCHEMA public CASCADE; CREATE SCHEMA public;";
  if (url.startsWith("pglite:")) {
    const where = url.slice("pglite:".length);
    if (where === "memory") return;
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite(where);
    try {
      await db.exec(sql);
    } finally {
      await db.close();
    }
    return;
  }
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}


export const encodeKey = (k: Uint8Array): string => base64urlnopad.encode(k);
