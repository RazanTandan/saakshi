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
import {
  demoNetwork,
  newDemoGenesis,
  storedGenesis,
  wipeDatabase,
  type DemoSettings,
} from "./demo/network.ts";
import { seedDemo } from "./demo/seed.ts";
import { PEOPLE, WITNESSES, type WitnessName } from "./local-network.ts";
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
  witnessOperatorTokens?: Record<string, string> | undefined;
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
  const witnessOperatorTokens = { ...fromFile.witnessOperatorTokens };
  for (const [k, v] of Object.entries(env)) {
    const m = /^WITNESS_OPERATOR_TOKEN_([A-Z0-9_]+)$/.exec(k);
    if (m?.[1] !== undefined && v !== undefined) witnessOperatorTokens[m[1].toLowerCase()] = v;
  }
  return {
    witnessOperatorTokens,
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

/** Not a valid PHC string, so verifyPassword always refuses it: demo staff sign in as personas. */
const DEMO_NO_PASSWORD = "!demo-persona-sign-in-only";

/** The coop personas as staff rows, with no usable password (ADR-0017). */
async function seedDemoStaff(db: Db): Promise<void> {
  const staff = new DrizzleStaffStore(db);
  const existing = await db.select({ id: schema.staff.id }).from(schema.staff).limit(1);
  if (existing.length > 0) return;
  for (const p of PEOPLE.filter((x) => x.orgId === "COOP")) {
    await staff.createStaff({
      id: p.personId,
      username: p.personId,
      passwordHash: DEMO_NO_PASSWORD,
      displayName: p.displayName,
      role: p.role as StaffRole,
      orgId: "COOP",
      branchId: p.branchId ?? null,
      personId: p.personId,
    });
  }
}

/** DEMO_MODE=true: the demo's secrets and public origin; null otherwise. */
export function demoSettings(env: Env): DemoSettings | null {
  if (env["DEMO_MODE"] !== "true") return null;
  const resetToken = env["DEMO_RESET_TOKEN"];
  if (resetToken === undefined || resetToken.length < 32) {
    throw new ConfigurationError("DEMO_RESET_TOKEN must be at least 32 characters");
  }
  // Render sets RENDER_EXTERNAL_URL; PUBLIC_ORIGIN overrides it (and serves anywhere else).
  const origin =
    env["PUBLIC_ORIGIN"] ??
    env["RENDER_EXTERNAL_URL"] ??
    `http://127.0.0.1:${env["PORT"] ?? "3000"}`;
  return {
    seed: key32(env["DEMO_SEED"], "DEMO_SEED"),
    resetToken,
    origin: origin.replace(/\/+$/, ""),
  };
}

const dbUrlFor = (env: Env, name: string): string =>
  env[`DATABASE_URL_${name.toUpperCase()}`] ?? `pglite:.local/db/${name}`;

/** The demo reset: empties the coop database first, then the witnesses' (see startWith). */
export async function wipeDemoDatabases(env: Env): Promise<void> {
  await wipeDatabase(dbUrlFor(env, "coop"));
  for (const id of WITNESSES) await wipeDatabase(dbUrlFor(env, `w_${id}`));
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

function positiveInt(env: Env, name: string): number | undefined {
  const text = env[name];
  if (text === undefined) return undefined;
  if (!/^[1-9][0-9]{0,8}$/.test(text)) {
    throw new ConfigurationError(`${name} must be a positive whole number`);
  }
  return Number(text);
}

/** WITNESS_READ_LIMIT_PER_IP: reads per IP per minute, on each witness. */
function readLimitOption(env: Env): { readLimitPerIp?: number } {
  const limit = positiveInt(env, "WITNESS_READ_LIMIT_PER_IP");
  return limit === undefined ? {} : { readLimitPerIp: limit };
}

/** Null (dashboard closed) when no token is set: a missing token must not mean open to all. */
function operatorToken(secrets: Secrets, id: string): { token: string } | null {
  const token = secrets.witnessOperatorTokens?.[id];
  if (token === undefined) return null;
  if (!/^[\x21-\x7e]{32,}$/.test(token)) {
    throw new ConfigurationError(
      `WITNESS_OPERATOR_TOKEN_${id.toUpperCase()} must be at least 32 characters, without spaces`,
    );
  }
  return { token };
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
export interface StartHooks {
  /** DEMO_MODE: called after POST /v1/demo/reset has answered (serve() restarts the process). */
  onDemoReset?: () => void;
}

export async function start(env: Env, hooks: StartHooks = {}): Promise<Running> {
  const closers: (() => Promise<void>)[] = [];
  try {
    return await startWith(env, closers, hooks);
  } catch (err) {
    for (const c of closers.reverse()) await c().catch(() => undefined);
    throw err;
  }
}

async function startWith(
  env: Env,
  closers: (() => Promise<void>)[],
  hooks: StartHooks,
): Promise<Running> {
  const mode = env["MODE"] ?? "cohosted";
  const secrets = loadSecrets(env);
  const dbUrl = (name: string) => dbUrlFor(env, name);
  const gossipMs = Number(env["GOSSIP_INTERVAL_MS"] ?? 10_000);
  const demo = demoSettings(env);
  if (demo !== null && mode !== "cohosted") {
    throw new ConfigurationError("DEMO_MODE=true needs MODE=cohosted");
  }

  // The demo derives its network from the log's own GENESIS; otherwise it is a config file.
  let network: NetworkConfig;
  let genesis: Entry | undefined;
  let coop: Connection<Db> | undefined;
  let freshDemo = false;
  if (demo !== null) {
    coop = await connect<Db>(dbUrl("coop"), API_MIGRATIONS, schema);
    closers.push(coop.close);
    const sequencerKey = key32(secrets.sequencerSecretKey, "SEQUENCER_SECRET_KEY");
    let g = await storedGenesis(coop.db);
    if (g === null) {
      // A fresh coop database is a fresh demo: no witness may keep an older log.
      for (const id of WITNESSES) await wipeDatabase(dbUrl(`w_${id}`));
      const witnessKeys = Object.fromEntries(
        WITNESSES.map((id) => [
          id,
          key32(secrets.witnessSecretKeys?.[id], `WITNESS_SECRET_KEY_${id.toUpperCase()}`),
        ]),
      ) as Record<WitnessName, Uint8Array>;
      g = newDemoGenesis(demo.seed, witnessKeys, new Date());
      freshDemo = true;
    }
    genesis = g;
    network = demoNetwork(g, sequencerKey, demo.origin);
  } else {
    network = loadNetworkConfig(env["NETWORK_CONFIG"] ?? "config/network.json");
    const genesisFile = env["GENESIS_FILE"] ?? ".local/genesis.json";
    if (existsSync(genesisFile)) genesis = readJson(genesisFile, "GENESIS") as Entry;
  }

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
    const token = operatorToken(secrets, id);
    const app = await buildWitnessApp(witness, loggerOptions(env) as boolean, {
      ...portalRootOption(env),
      ...readLimitOption(env),
      operatorToken: token,
      trustProxyHops: positiveInt(env, "TRUST_PROXY_HOPS") ?? 0,
    });
    if (token === null) {
      app.log.warn(
        `WITNESS_OPERATOR_TOKEN_${id.toUpperCase()} is not set: the oversight dashboard is closed`,
      );
    }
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

  if (coop === undefined) {
    coop = await connect<Db>(dbUrl("coop"), API_MIGRATIONS, schema);
    closers.push(coop.close);
  }
  const conn = coop;
  const sequencer = await Sequencer.open({
    network,
    secretKey: key32(secrets.sequencerSecretKey, "SEQUENCER_SECRET_KEY"),
    store: new DrizzleSequencerStore(conn.db),
    witnesses: clients,
    ...(genesis === undefined ? {} : { genesis }),
  });
  if (demo !== null) await seedDemoStaff(conn.db);
  else await seedStaff(conn.db, env["STAFF_FILE"] ?? ".local/staff.json");

  const pii: PiiKeys = {
    encKey: key32(secrets.piiEncKey, "PII_ENC_KEY"),
    hmacKey: key32(secrets.piiHmacKey, "PII_HMAC_KEY"),
  };
  const members = new DrizzleMembersStore(conn.db);
  if (freshDemo && demo !== null) {
    await seedDemo({
      sequencer,
      logId: network.logId,
      members,
      pii,
      seed: demo.seed,
      clock: Date.now,
    });
  }
  const app = await buildApi({
    sequencer,
    staff: new DrizzleStaffStore(conn.db),
    members,
    pii,
    ...(demo === null
      ? {}
      : {
          demo: {
            seed: demo.seed,
            resetToken: demo.resetToken,
            onReset: hooks.onDemoReset ?? (() => undefined),
          },
        }),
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
        ...readLimitOption(env),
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

export interface Served {
  /** The address the server listens on, e.g. http://127.0.0.1:3000. */
  address: string;
  current: () => Running;
  /** The demo reset: close, wipe the four databases, start again on the same port. */
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

/**
 * Starts and listens. In DEMO_MODE, POST /v1/demo/reset restarts the whole runtime in this process
 * on the same port with empty databases, which start a new demo log. If that restart fails,
 * `onFatal` is called (main.ts exits, and the host restarts the container).
 */
export async function serve(
  env: Env,
  listen: { port: number; host: string },
  onFatal: (err: unknown) => void = () => undefined,
): Promise<Served> {
  let resetting: Promise<void> | null = null;
  const hooks: StartHooks = {
    onDemoReset: () => {
      reset().catch(onFatal);
    },
  };
  let running = await start(env, hooks);
  const address = await running.app.listen(listen);
  const port = Number(new URL(address).port);
  function reset(): Promise<void> {
    resetting ??= (async () => {
      try {
        await running.close();
        await wipeDemoDatabases(env);
        running = await start(env, hooks);
        await running.app.listen({ ...listen, port });
        running.app.log.warn({ logId: running.sequencer?.state.logId }, "demo reset: new log");
      } finally {
        resetting = null;
      }
    })();
    return resetting;
  }
  return {
    address,
    current: () => running,
    reset,
    close: async () => {
      await resetting?.catch(() => undefined);
      await running.close();
    },
  };
}
