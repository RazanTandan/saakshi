/**
 * Process wiring shared by main.ts and the tests: configuration from the environment,
 * database connections (Postgres, or PGlite on disk for zero-service local runs) and
 * the three run modes (ADR-0007).
 */
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { base64urlnopad } from "@scure/base";
import type { FastifyInstance, FastifyServerOptions } from "fastify";
import { drizzle as drizzlePg } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { loadNetworkConfig, type NetworkConfig } from "@saakshi/config";
import type { Entry } from "@saakshi/shared";
import {
  buildWitnessApp,
  DrizzleStore,
  MIGRATIONS_DIR as WITNESS_MIGRATIONS,
  witnessSchema,
  type Db as WitnessDb,
  Witness,
  witnessPlugin,
} from "@saakshi/witness";
import pg from "pg";
import { hashPassword } from "./auth/password.ts";
import { MIGRATIONS_DIR as API_MIGRATIONS, schema, type Db } from "./db/index.ts";
import { buildApi, LOG_REDACT } from "./http/app.ts";
import { DrizzleMembersStore } from "./members-store.ts";
import type { PiiKeys } from "./pii.ts";
import { Sequencer } from "./sequencer.ts";
import { DrizzleStaffStore, type StaffRole } from "./staff-store.ts";
import { DrizzleSequencerStore } from "./store.ts";
import { httpWitnessClient, localWitnessClient, type WitnessClient } from "./witness-client.ts";

export type Env = Record<string, string | undefined>;

export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigurationError";
  }
}

const key32 = (text: string | undefined, name: string): Uint8Array => {
  if (text === undefined) throw new ConfigurationError(`${name} is not set`);
  let bytes: Uint8Array;
  try {
    bytes = base64urlnopad.decode(text);
  } catch {
    throw new ConfigurationError(`${name} must be base64url`);
  }
  if (bytes.length !== 32) throw new ConfigurationError(`${name} must be 32 bytes`);
  return bytes;
};

export interface Secrets {
  sequencerSecretKey?: string | undefined;
  witnessSecretKeys?: Record<string, string> | undefined;
  piiEncKey?: string | undefined;
  piiHmacKey?: string | undefined;
}

/** Env vars win over the dev secrets file (.local/secrets.json). */
export function loadSecrets(env: Env): Secrets {
  const file = env["SECRETS_FILE"] ?? ".local/secrets.json";
  const fromFile: Secrets = existsSync(file)
    ? (JSON.parse(readFileSync(file, "utf8")) as Secrets)
    : {};
  const witnessSecretKeys = { ...fromFile.witnessSecretKeys };
  for (const [k, v] of Object.entries(env)) {
    const m = /^WITNESS_SECRET_KEY_([A-Z0-9_]+)$/.exec(k);
    if (m?.[1] !== undefined && v !== undefined) witnessSecretKeys[m[1].toLowerCase()] = v;
  }
  return {
    sequencerSecretKey: env["SEQUENCER_SECRET_KEY"] ?? fromFile.sequencerSecretKey,
    witnessSecretKeys,
    piiEncKey: env["PII_ENC_KEY"] ?? fromFile.piiEncKey,
    piiHmacKey: env["PII_HMAC_KEY"] ?? fromFile.piiHmacKey,
  };
}

export interface Connection<D> {
  db: D;
  close: () => Promise<void>;
}

/**
 * `postgres://...` connects to Postgres; `pglite:<dir>` opens an embedded database in that
 * directory (local runs without Docker); `pglite:memory` keeps it in memory.
 */
export async function connect<D>(
  url: string,
  migrationsFolder: string,
  tables: Record<string, unknown>,
): Promise<Connection<D>> {
  if (url.startsWith("pglite:")) {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const { migrate } = await import("drizzle-orm/pglite/migrator");
    const where = url.slice("pglite:".length);
    if (where !== "memory") mkdirSync(resolve(where), { recursive: true });
    const client = where === "memory" ? new PGlite() : new PGlite(resolve(where));
    const db = drizzle({ client, schema: tables });
    await migrate(db, { migrationsFolder });
    return { db: db as unknown as D, close: () => client.close() };
  }
  const pool = new pg.Pool({ connectionString: url, max: 3 });
  const db = drizzlePg({ client: pool, schema: tables });
  await migratePg(db, { migrationsFolder });
  return { db: db as unknown as D, close: () => pool.end() };
}

function readJson(path: string, what: string): unknown {
  if (!existsSync(path))
    throw new ConfigurationError(`${what} not found at ${path} (run pnpm setup:local)`);
  return JSON.parse(readFileSync(path, "utf8"));
}

interface StaffSeed {
  username: string;
  password: string;
  displayName: string;
  role: StaffRole;
  personId: string;
  branchId: string | null;
}

async function seedStaff(db: Db, file: string): Promise<number> {
  const staff = new DrizzleStaffStore(db);
  const existing = await db.select({ id: schema.staff.id }).from(schema.staff).limit(1);
  if (existing.length > 0 || !existsSync(file)) return 0;
  const seeds = JSON.parse(readFileSync(file, "utf8")) as StaffSeed[];
  for (const s of seeds) {
    await staff.createStaff({
      id: s.username,
      username: s.username,
      passwordHash: hashPassword(s.password),
      displayName: s.displayName,
      role: s.role,
      orgId: "COOP",
      branchId: s.branchId,
      personId: s.personId,
    });
  }
  return seeds.length;
}

export interface Running {
  app: FastifyInstance;
  sequencer?: Sequencer;
  witnesses: Witness[];
  close: () => Promise<void>;
}

function loggerOptions(env: Env): FastifyServerOptions["logger"] {
  if (env["LOG_LEVEL"] === "silent") return false;
  return { level: env["LOG_LEVEL"] ?? "info", redact: LOG_REDACT };
}

async function openWitnessFor(
  network: NetworkConfig,
  id: string,
  secrets: Secrets,
  url: string,
  closers: (() => Promise<void>)[],
): Promise<Witness> {
  const conn = await connect<WitnessDb>(url, WITNESS_MIGRATIONS, witnessSchema);
  closers.push(conn.close);
  return Witness.open({
    network,
    witnessId: id,
    secretKey: key32(secrets.witnessSecretKeys?.[id], `WITNESS_SECRET_KEY_${id.toUpperCase()}`),
    store: new DrizzleStore(conn.db),
  });
}

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
  return res.json();
}

/**
 * The built web app: WEB_ROOT, else apps/web/dist when it has been built. WEB_ROOT=off serves
 * no app (API only).
 */
/** PORTAL_ROOT, or "off", else apps/web/dist-portal when it has been built. */
function portalRootOption(env: Env): { portalRoot?: string } {
  const configured = env["PORTAL_ROOT"];
  if (configured === "off") return {};
  if (configured !== undefined) return { portalRoot: resolve(configured) };
  const built = fileURLToPath(new URL("../../web/dist-portal", import.meta.url));
  return existsSync(join(built, "portal.html")) ? { portalRoot: built } : {};
}

function webRootOption(env: Env): { webRoot?: string } {
  const configured = env["WEB_ROOT"];
  if (configured === "off") return {};
  if (configured !== undefined) return { webRoot: resolve(configured) };
  const built = fileURLToPath(new URL("../../web/dist", import.meta.url));
  return existsSync(join(built, "index.html")) ? { webRoot: built } : {};
}

/**
 * Starts one process in the given mode. Does not listen; the caller does. If startup fails,
 * every database opened so far is closed before the error is rethrown.
 */
export async function start(env: Env): Promise<Running> {
  const closers: (() => Promise<void>)[] = [];
  try {
    return await startWith(env, closers);
  } catch (err) {
    for (const c of closers.reverse()) await c().catch(() => undefined);
    throw err;
  }
}

async function startWith(env: Env, closers: (() => Promise<void>)[]): Promise<Running> {
  const mode = env["MODE"] ?? "cohosted";
  const network = loadNetworkConfig(env["NETWORK_CONFIG"] ?? "config/network.json");
  const secrets = loadSecrets(env);
  const dbUrl = (name: string) =>
    env[`DATABASE_URL_${name.toUpperCase()}`] ?? `pglite:.local/db/${name}`;
  const gossipMs = Number(env["GOSSIP_INTERVAL_MS"] ?? 10_000);

  if (mode === "witness") {
    const id = env["WITNESS_ID"];
    if (id === undefined) throw new ConfigurationError("WITNESS_ID is not set");
    const witness = await openWitnessFor(
      network,
      id,
      secrets,
      env["DATABASE_URL"] ?? dbUrl(`w_${id}`),
      closers,
    );
    const app = await buildWitnessApp(
      witness,
      loggerOptions(env) as boolean,
      portalRootOption(env),
    );
    witness.startGossip(gossipMs, (url) => fetchJson(`${url}/v1/checkpoint`));
    return {
      app,
      witnesses: [witness],
      close: async () => {
        witness.stopGossip();
        await app.close();
        for (const c of closers.reverse()) await c();
      },
    };
  }
  if (mode !== "cohosted" && mode !== "sequencer") {
    throw new ConfigurationError(`MODE must be cohosted, sequencer or witness (got ${mode})`);
  }

  const witnesses: Witness[] = [];
  let clients: WitnessClient[];
  if (mode === "cohosted") {
    for (const w of network.witnesses) {
      witnesses.push(await openWitnessFor(network, w.id, secrets, dbUrl(`w_${w.id}`), closers));
    }
    clients = witnesses.map(localWitnessClient);
  } else {
    clients = network.witnesses.map((w) => httpWitnessClient(w.id, w.url));
  }

  const conn = await connect<Db>(dbUrl("coop"), API_MIGRATIONS, schema);
  closers.push(conn.close);
  const genesisFile = env["GENESIS_FILE"] ?? ".local/genesis.json";
  const sequencer = await Sequencer.open({
    network,
    secretKey: key32(secrets.sequencerSecretKey, "SEQUENCER_SECRET_KEY"),
    store: new DrizzleSequencerStore(conn.db),
    witnesses: clients,
    ...(existsSync(genesisFile) ? { genesis: readJson(genesisFile, "GENESIS") as Entry } : {}),
  });
  await seedStaff(conn.db, env["STAFF_FILE"] ?? ".local/staff.json");

  const pii: PiiKeys = {
    encKey: key32(secrets.piiEncKey, "PII_ENC_KEY"),
    hmacKey: key32(secrets.piiHmacKey, "PII_HMAC_KEY"),
  };
  const app = await buildApi({
    sequencer,
    staff: new DrizzleStaffStore(conn.db),
    members: new DrizzleMembersStore(conn.db),
    pii,
    network,
    secureCookies: env["SECURE_COOKIES"] !== "false",
    corsOrigins: mode === "sequencer" ? network.witnesses.map((w) => new URL(w.url).origin) : [],
    logger: loggerOptions(env),
    ...webRootOption(env),
    ...(env["LOGIN_LIMIT_PER_IP"] === undefined
      ? {}
      : { loginLimitPerIp: Number(env["LOGIN_LIMIT_PER_IP"]) }),
    ...(env["INTENT_LIMIT_PER_KEY"] === undefined
      ? {}
      : { intentLimitPerKey: Number(env["INTENT_LIMIT_PER_KEY"]) }),
  });

  if (mode === "cohosted") {
    // Each witness keeps its own key and database; they only share the process (ADR-0007).
    const byUrl = new Map(network.witnesses.map((w, i) => [w.url, witnesses[i]]));
    // The portal reaches the other witnesses on the same host, wherever it is served.
    const publicUrls = Object.fromEntries(network.witnesses.map((w) => [w.id, `/w/${w.id}`]));
    for (const w of witnesses) {
      await app.register(witnessPlugin, {
        witness: w,
        prefix: `/w/${w.id}`,
        publicUrls,
        sequencerUrl: "", // the oversight app submits to this same origin
        ...portalRootOption(env),
      });
      w.startGossip(gossipMs, async (url) => byUrl.get(url)?.latestCheckpoint()?.json ?? null);
    }
  }
  sequencer.start(Number(env["BATCH_INTERVAL_MS"] ?? 2000));

  return {
    app,
    sequencer,
    witnesses,
    close: async () => {
      sequencer.stop();
      for (const w of witnesses) w.stopGossip();
      await app.close();
      for (const c of closers.reverse()) await c();
    },
  };
}
