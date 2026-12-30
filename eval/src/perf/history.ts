/**
 * Synthetic history for the scale measurements: a fresh local network (as `pnpm setup:local`
 * makes), and a real sequencer and three real witnesses on PGlite directories, filled through
 * the normal write path (sequencer.submit, seal, replicate, cosign). Nothing is bulk-loaded, so
 * the databases are exactly what the co-hosted server would have written itself.
 *
 * Workload: N members open accounts on day 0 (propose, approve, execute, first deposit); then
 * every day, each member makes on average `perMemberPerDay` counter transactions: 60% deposits
 * of Rs 500 to Rs 20,000 and 40% withdrawals of up to Rs 25,000 (the direct tier) when the
 * balance allows. One "busy" member (a business account) makes `busyEntries` transactions in
 * total, so the portal can be timed on a 500-entry account. Transactions arrive in bursts of
 * up to 500, each sealed in one checkpoint, spread over 09:00–17:00.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad } from "@scure/base";
import {
  DrizzleSequencerStore,
  localWitnessClient,
  MIGRATIONS_DIR,
  Sequencer,
  sequencerSchema,
  type Db,
} from "@saakshi/api";
import { connect } from "@saakshi/api/runtime";
import { generateLocalNetwork, WITNESSES } from "@saakshi/api/local-network";
import { parseNetworkConfig, type NetworkConfig } from "@saakshi/config";
import {
  accountRefFromSecret,
  cardCodes,
  DEFAULT_POLICY,
  signEntry,
  type Entry,
  type EntryKind,
  type JsonValue,
} from "@saakshi/shared";
import {
  DrizzleStore,
  MIGRATIONS_DIR as WITNESS_MIGRATIONS,
  Witness,
  witnessSchema,
  type Db as WitnessDb,
} from "@saakshi/witness";
import { Rng } from "../attacks/kit.ts";

const DAY = 86_400_000;
const enc = new TextEncoder();
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function ulid(ms: number, n: number): string {
  let t = "";
  let v = ms;
  for (let i = 0; i < 10; i++) {
    t = (CROCKFORD[v % 32] ?? "0") + t;
    v = Math.floor(v / 32);
  }
  let r = "";
  let c = n;
  for (let i = 0; i < 16; i++) {
    r = (CROCKFORD[c % 32] ?? "0") + r;
    c = Math.floor(c / 32);
  }
  return t + r;
}

export interface HistoryOptions {
  members: number;
  days: number;
  perMemberPerDay: number;
  busyEntries: number;
  seed: number;
  onProgress?: (line: string) => void;
}

export interface History {
  /** Directory holding config/, .local/ and the PGlite databases. */
  dir: string;
  env: Record<string, string>;
  network: NetworkConfig;
  staff: { username: string; password: string; role: string }[];
  keys: Record<string, { keyId: string; secretKey: Uint8Array }>;
  logId: string;
  size: number;
  memberRefs: string[];
  busyRef: string;
  /** The busy member's card backup code, as typed into the portal. */
  busyCode: string;
  /** Last virtual time used (ms); the real clock must be later when the server starts. */
  endMs: number;
  fillMs: number;
}

/** Databases as the runtime names them (`DATABASE_URL_<NAME>`). */
export function dbEnv(dir: string): Record<string, string> {
  const out: Record<string, string> = { DATABASE_URL_COOP: `pglite:${join(dir, "db", "coop")}` };
  for (const id of WITNESSES)
    out[`DATABASE_URL_W_${id.toUpperCase()}`] = `pglite:${join(dir, "db", `w_${id}`)}`;
  return out;
}

export async function buildHistory(opts: HistoryOptions): Promise<History> {
  const rng = new Rng(opts.seed);
  const startMs = Date.now() - (opts.days + 2) * DAY;
  const clock = { ms: startMs };
  const now = () => clock.ms;
  const net = generateLocalNetwork({
    mode: "cohosted",
    origin: "http://127.0.0.1",
    now: new Date(startMs),
    // One teller signs the whole history: far more a day than the default limit lets them.
    policy: { ...DEFAULT_POLICY, dailyDirectLimitPaisa: "1000000000000" },
  });
  const dir = mkdtempSync(join(tmpdir(), "saakshi-eval-"));
  for (const [path, value] of Object.entries(net.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(value));
  }
  const network = parseNetworkConfig(net.files["config/network.json"]);
  const secrets = net.files[".local/secrets.json"] as {
    sequencerSecretKey: string;
    witnessSecretKeys: Record<string, string>;
  };
  const keys: History["keys"] = {};
  for (const [path, v] of Object.entries(net.files)) {
    const m = /^\.local\/keys\/(.+)\.json$/.exec(path);
    if (m?.[1] === undefined) continue;
    const k = v as { keyId: string; secretKey: string };
    keys[m[1]] = { keyId: k.keyId, secretKey: base64urlnopad.decode(k.secretKey) };
  }
  const env: Record<string, string> = {
    NETWORK_CONFIG: join(dir, "config/network.json"),
    SECRETS_FILE: join(dir, ".local/secrets.json"),
    GENESIS_FILE: join(dir, ".local/genesis.json"),
    STAFF_FILE: join(dir, ".local/staff.json"),
    ...dbEnv(dir),
  };

  const closers: (() => Promise<void>)[] = [];
  const witnesses: Witness[] = [];
  for (const id of WITNESSES) {
    const conn = await connect<WitnessDb>(
      env[`DATABASE_URL_W_${id.toUpperCase()}`] ?? "",
      WITNESS_MIGRATIONS,
      witnessSchema,
    );
    closers.push(conn.close);
    witnesses.push(
      await Witness.open({
        network,
        witnessId: id,
        secretKey: base64urlnopad.decode(secrets.witnessSecretKeys[id] ?? ""),
        store: new DrizzleStore(conn.db),
        clock: now,
      }),
    );
  }
  const coop = await connect<Db>(env["DATABASE_URL_COOP"] ?? "", MIGRATIONS_DIR, sequencerSchema);
  closers.push(coop.close);
  const seq = await Sequencer.open({
    network,
    secretKey: base64urlnopad.decode(secrets.sequencerSecretKey),
    store: new DrizzleSequencerStore(coop.db),
    witnesses: witnesses.map(localWitnessClient),
    genesis: net.files[".local/genesis.json"] as Entry,
    clock: now,
    maxBatch: 1_000_000, // seal only when told to, so each burst is one checkpoint
    maxEntriesPerRequest: 500,
  });

  const t0 = performance.now();
  let intent = 0;
  let waiting = 0;
  const seal = async () => {
    await seq.tick();
    if (seq.committed !== seq.size)
      throw new Error(`fill: ${String(seq.size - seq.committed)} entries not committed`);
    waiting = 0;
  };
  const sign = async (person: string, kind: EntryKind, body: unknown) => {
    const k = keys[person];
    if (k === undefined) throw new Error(`no key for ${person}`);
    clock.ms += 100;
    const e = signEntry(
      0,
      {
        v: 1,
        logId: net.logId,
        intentId: ulid(clock.ms, ++intent),
        kind,
        keyId: k.keyId,
        signedAt: new Date(clock.ms).toISOString(),
        body: body as JsonValue,
      },
      k.secretKey,
    );
    const r = await seq.submit({ signed: e.signed, sig: e.sig });
    if (r.status !== 202) throw new Error(`fill: ${kind} rejected: ${JSON.stringify(r.body)}`);
    if (++waiting >= 500) await seal();
    return r.body["seq"] as number;
  };

  // Each member holds a card; the ledger sees only accountRef = H(card secret), as in production.
  const secretOf = (i: number) =>
    sha256(enc.encode(`eval-member:${String(opts.seed)}:${String(i)}`)).slice(0, 16);
  const refOf = (i: number) => accountRefFromSecret(secretOf(i));
  const memberRefs = Array.from({ length: opts.members }, (_, i) => refOf(i));
  const busyRef = memberRefs[0] ?? refOf(0);
  const balance = new Map<string, bigint>();
  const kyc = "ab".repeat(32);

  await seal(); // GENESIS, at the time it was signed

  // Day 0: accounts open.
  clock.ms = startMs + 9 * 3_600_000;
  for (const ref of memberRefs) {
    const p = await sign("teller1", "PROPOSE", {
      action: { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: kyc },
    });
    await sign("manager1", "APPROVE", { proposalSeq: p });
    await sign("teller1", "EXECUTE", { proposalSeq: p });
    const first = BigInt(rng.rupees(1_000, 50_000)) * 100n;
    await sign("teller1", "DEPOSIT", {
      accountRef: ref,
      amountPaisa: first.toString(),
      channel: "COUNTER",
    });
    balance.set(ref, first);
  }
  await seal();
  opts.onProgress?.(`day 0: ${String(opts.members)} accounts open (${String(seq.size)} entries)`);

  const perDay = Math.round(opts.members * opts.perMemberPerDay);
  const busyPerDay = opts.busyEntries / opts.days;
  for (let day = 1; day <= opts.days; day++) {
    const bursts = Math.max(1, Math.ceil(perDay / 500));
    let busyDue = Math.round(busyPerDay * day) - Math.round(busyPerDay * (day - 1));
    for (let b = 0; b < bursts; b++) {
      clock.ms = Math.max(
        clock.ms,
        startMs + day * DAY + 9 * 3_600_000 + Math.floor((b * 8 * 3_600_000) / bursts),
      );
      const n = Math.min(500, perDay - b * 500);
      for (let i = 0; i < n; i++) {
        // Spread the busy member's transactions evenly over the day's bursts.
        const busy = busyDue > 0 && rng.next() < busyDue / (perDay - b * 500 - i);
        if (busy) busyDue--;
        const ref = busy ? busyRef : (memberRefs[rng.int(1, memberRefs.length - 1)] ?? busyRef);
        const bal = balance.get(ref) ?? 0n;
        const cap = bal < 2_500_000n ? bal : 2_500_000n;
        if (rng.next() < 0.4 && cap >= 50_000n) {
          const amount = BigInt(rng.int(500, Number(cap / 100n))) * 100n;
          await sign("teller1", "WITHDRAWAL", { accountRef: ref, amountPaisa: amount.toString() });
          balance.set(ref, bal - amount);
        } else {
          const amount = BigInt(rng.rupees(500, 20_000)) * 100n;
          await sign("teller1", "DEPOSIT", {
            accountRef: ref,
            amountPaisa: amount.toString(),
            channel: "COUNTER",
          });
          balance.set(ref, bal + amount);
        }
      }
      if (waiting > 0) await seal();
    }
    if (day % 10 === 0 || day === opts.days) {
      opts.onProgress?.(
        `day ${String(day)}: ${String(seq.size)} entries (${((performance.now() - t0) / 1000).toFixed(0)} s)`,
      );
    }
  }
  const fillMs = performance.now() - t0;
  seq.stop();
  for (const c of closers.reverse()) await c();
  return {
    dir,
    env,
    network,
    staff: net.staff,
    keys,
    logId: net.logId,
    size: seq.size,
    memberRefs,
    busyRef,
    busyCode: cardCodes(secretOf(0)).fallbackCode,
    endMs: clock.ms,
    fillMs,
  };
}
