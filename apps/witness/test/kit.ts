/** Witness test kit: keys, a pinned genesis, PGlite databases and a minimal sequencer. */
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { applyEntry, initialState, type State, stateHash } from "@saakshi/rules";
import {
  DEFAULT_POLICY,
  entryLeafData,
  signEntry,
  type Entry,
  type EntryKind,
  type JsonValue,
  type OrgId,
  type Role,
} from "@saakshi/shared";
import { parseNetworkConfig, type NetworkConfig } from "@saakshi/config";
import {
  leafHash,
  MerkleTree,
  signCheckpoint,
  signedCheckpointToJson,
  type SignedCheckpointJson,
} from "@saakshi/tlog";
import { schema, MIGRATIONS_DIR, type Db } from "../src/db/index.ts";
import { DrizzleStore, type Store } from "../src/store.ts";
import { Witness } from "../src/witness.ts";

export const LOG_ID = "saakshi-test";
const enc = new TextEncoder();
const sk = (label: string): Uint8Array => sha256(enc.encode(`witness-test:${label}`));
const b64u = (b: Uint8Array): string => base64urlnopad.encode(b);

export const SEQUENCER_SK = sk("sequencer");
export const WITNESS_IDS = ["regulator", "auditor", "federation"] as const;
export type WitnessId = (typeof WITNESS_IDS)[number];
export const WITNESS_SK: Record<WitnessId, Uint8Array> = {
  regulator: sk("w-regulator"),
  auditor: sk("w-auditor"),
  federation: sk("w-federation"),
};

export interface Person {
  keyId: string;
  personId: string;
  role: Role;
  orgId: OrgId;
  branchId?: string;
  sk: Uint8Array;
}

function person(name: string, role: Role, orgId: OrgId, branchId?: string): Person {
  const p: Person = { keyId: `k_${name}`, personId: name, role, orgId, sk: sk(`p-${name}`) };
  if (branchId !== undefined) p.branchId = branchId;
  return p;
}

export const P = {
  govReg: person("gov_reg", "GOVERNOR", "REGULATOR"),
  govAud: person("gov_aud", "GOVERNOR", "AUDITOR"),
  govFed: person("gov_fed", "GOVERNOR", "FEDERATION"),
  teller1: person("teller1", "TELLER", "COOP", "ktm"),
  manager1: person("manager1", "MANAGER", "COOP", "ktm"),
  manager2: person("manager2", "MANAGER", "COOP", "ktm"),
  board1: person("board1", "BOARD", "COOP"),
  board2: person("board2", "BOARD", "COOP"),
  auditor1: person("auditor1", "AUDITOR", "AUDITOR"),
  regulator1: person("regulator1", "REGULATOR", "REGULATOR"),
} as const;
export type PersonName = keyof typeof P;

export const T0 = Date.parse("2026-12-23T10:00:00.000Z");
export const iso = (ms: number): string => new Date(ms).toISOString();
export const HASH = "ab".repeat(32);
export const acct = (name: string): string => b64u(sha256(enc.encode(`account:${name}`)));
export const npr = (rupees: number): string => (BigInt(rupees) * 100n).toString();

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
function ulid(n: number): string {
  let out = "";
  let v = n;
  for (let i = 0; i < 21; i++) {
    out = (CROCKFORD[v % 32] ?? "0") + out;
    v = Math.floor(v / 32);
  }
  return `01JH8${out}`;
}

/** A mutable test clock shared by the sequencer and witnesses. */
export const clock = { ms: T0 };
export const now = (): number => clock.ms;

export function signedEntry(
  seq: number,
  who: Person,
  kind: EntryKind,
  body: unknown,
  intent: number,
  signedAt = iso(clock.ms),
  logId = LOG_ID,
): Entry {
  return signEntry(
    seq,
    {
      v: 1,
      logId,
      intentId: ulid(intent),
      kind,
      keyId: who.keyId,
      signedAt,
      body: body as JsonValue,
    },
    who.sk,
  );
}

function keySpec(p: Person): Record<string, JsonValue> {
  const spec: Record<string, JsonValue> = {
    keyId: p.keyId,
    publicKey: b64u(ed25519.getPublicKey(p.sk)),
    role: p.role,
    personId: p.personId,
    orgId: p.orgId,
  };
  if (p.branchId !== undefined) spec["branchId"] = p.branchId;
  return spec;
}

export function genesisEntry(variant = ""): Entry {
  return signedEntry(
    0,
    P.govReg,
    "GENESIS",
    {
      logId: LOG_ID,
      policy: DEFAULT_POLICY as unknown as JsonValue,
      initialKeys: Object.values(P).map(keySpec),
      witnesses: WITNESS_IDS.map((id) => ({
        id: variant === "" ? id : `${id}-${variant}`,
        publicKey: b64u(ed25519.getPublicKey(WITNESS_SK[id])),
      })),
    },
    0,
    iso(T0),
  );
}

export function network(genesis: Entry = genesisEntry()): NetworkConfig {
  return parseNetworkConfig({
    logId: LOG_ID,
    sequencerPublicKey: b64u(ed25519.getPublicKey(SEQUENCER_SK)),
    quorum: 2,
    witnesses: WITNESS_IDS.map((id, i) => ({
      id,
      publicKey: b64u(ed25519.getPublicKey(WITNESS_SK[id])),
      url: `http://witness-${String(i)}.test`,
    })),
    genesisHash: bytesToHex(sha256(entryLeafData(genesis))),
  });
}

// ---------------------------------------------------------------------------

export interface TestDb {
  db: Db;
  pg: PGlite;
}

export async function openPglite(): Promise<TestDb> {
  const pg = new PGlite();
  const db = drizzle({ client: pg, schema });
  await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  return { db: db as unknown as Db, pg };
}

/** Wraps a store and counts every call (gossip must make none when nothing changed). */
export function countingStore(inner: Store): { store: Store; calls: string[] } {
  const calls: string[] = [];
  const store = new Proxy(inner, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver) as unknown;
      if (typeof v !== "function") return v;
      return (...args: unknown[]) => {
        calls.push(String(prop));
        return (v as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  return { store, calls };
}

export async function openWitness(
  id: WitnessId,
  opts: { db?: TestDb; net?: NetworkConfig; store?: Store } = {},
): Promise<{ witness: Witness; db: TestDb }> {
  const db = opts.db ?? (await openPglite());
  const witness = await Witness.open({
    network: opts.net ?? network(),
    witnessId: id,
    secretKey: WITNESS_SK[id],
    store: opts.store ?? new DrizzleStore(db.db),
    clock: now,
  });
  return { witness, db };
}

// ---------------------------------------------------------------------------

/**
 * A minimal sequencer: queues signed entries, and on `checkpoint()` applies them with
 * ctx.now = checkpoint time, extends its tree and signs the checkpoint.
 */
export class TestSequencer {
  readonly state: State = initialState(LOG_ID);
  readonly tree = new MerkleTree();
  readonly entries: Entry[] = [];
  private pending: Entry[] = [];
  private intent = 1;

  constructor(genesis: Entry = genesisEntry()) {
    this.pending.push(genesis);
  }

  stateHash(): string {
    return stateHash(this.state);
  }

  get nextSeq(): number {
    return this.entries.length + this.pending.length;
  }

  add(who: PersonName | Person, kind: EntryKind, body: unknown): Entry {
    const p = typeof who === "string" ? P[who] : who;
    const e = signedEntry(this.nextSeq, p, kind, body, this.intent++);
    this.pending.push(e);
    return e;
  }

  /** Queues an entry without any validation (to test witness-side rule enforcement). */
  addRaw(e: Entry): void {
    this.pending.push(e);
  }

  /** Applies pending entries and returns `{checkpoint, entries}` for the new batch. */
  checkpoint(opts: { check?: boolean; at?: number } = {}): {
    checkpoint: SignedCheckpointJson;
    entries: Entry[];
  } {
    const timestamp = iso(opts.at ?? clock.ms);
    const batch = this.pending;
    this.pending = [];
    for (const e of batch) {
      const r = applyEntry(this.state, e, { now: timestamp });
      if (opts.check !== false && !r.ok)
        throw new Error(`sequencer: seq ${String(e.seq)} ${r.code}`);
      this.tree.append(leafHash(entryLeafData(e)));
      this.entries.push(e);
    }
    return { checkpoint: this.sign(this.tree.size, timestamp), entries: batch };
  }

  sign(
    size: number,
    timestamp: string,
    key = SEQUENCER_SK,
    root = this.tree.root(size),
  ): SignedCheckpointJson {
    const cp = { logId: LOG_ID, treeSize: size, rootHash: root, timestamp };
    return signedCheckpointToJson({
      ...cp,
      sequencerSig: signCheckpoint(cp, key),
      cosignatures: [],
    });
  }
}
