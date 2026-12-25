/**
 * Neon scales a database to zero only after 5 minutes without queries, and bills compute hours
 * while it runs (ADR-0017). So a co-hosted server with no traffic must send no queries at all:
 * not from the sequencer's batch timer, not from witness gossip, not from the uptime pinger's
 * /v1/health/live. Measured over the real Postgres wire protocol (pglite-socket), counting every
 * query the `pg` driver sends, exactly as it would reach Neon.
 */
import type { AddressInfo } from "node:net";
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { base64urlnopad } from "@scure/base";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { WITNESSES } from "../src/local-network.ts";
import { serve, type Env, type Served } from "../src/runtime.ts";

const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
const sockets: { db: PGlite; server: PGLiteSocketServer }[] = [];
let served: Served;

// Every query the driver sends, wherever it comes from (pool.query goes through Client.query).
let queries: string[] = [];
// eslint-disable-next-line @typescript-eslint/unbound-method -- re-applied with the right `this`
const original = pg.Client.prototype.query;
pg.Client.prototype.query = function (this: pg.Client, ...args: unknown[]) {
  const first = args[0];
  queries.push(typeof first === "string" ? first : String((first as { text?: unknown }).text));
  return (original as (...a: unknown[]) => unknown).apply(this, args);
} as typeof original;

async function database(): Promise<string> {
  const db = await PGlite.create();
  const server = new PGLiteSocketServer({ db, port: 0, host: "127.0.0.1", maxConnections: 8 });
  await server.start();
  sockets.push({ db, server });
  const { port } = (server as unknown as { server: { address(): AddressInfo } }).server.address();
  return `postgres://postgres:postgres@127.0.0.1:${String(port)}/postgres`;
}

beforeAll(async () => {
  const env: Env = {
    MODE: "cohosted",
    DEMO_MODE: "true",
    DEMO_SEED: b64u(randomBytes(32)),
    DEMO_RESET_TOKEN: "r".repeat(40),
    SECRETS_FILE: "does-not-exist.json",
    SEQUENCER_SECRET_KEY: b64u(ed25519.utils.randomSecretKey()),
    PII_ENC_KEY: b64u(randomBytes(32)),
    PII_HMAC_KEY: b64u(randomBytes(32)),
    DATABASE_URL_COOP: await database(),
    LOG_LEVEL: "silent",
    // Far shorter than production (2 s batches, 10 s gossip), so many idle rounds run.
    BATCH_INTERVAL_MS: "20",
    GOSSIP_INTERVAL_MS: "50",
    WEB_ROOT: "off",
    PORTAL_ROOT: "off",
  };
  for (const id of WITNESSES) {
    env[`WITNESS_SECRET_KEY_${id.toUpperCase()}`] = b64u(ed25519.utils.randomSecretKey());
    env[`DATABASE_URL_W_${id.toUpperCase()}`] = await database();
  }
  served = await serve(env, { port: 0, host: "127.0.0.1" });
});

afterAll(async () => {
  await served.close();
  for (const s of sockets) {
    await s.server.stop();
    await s.db.close();
  }
  pg.Client.prototype.query = original;
});

it("sends no database queries while idle, uptime pings included", async () => {
  // Boot and the seed did query, over the wire: the counter sees real traffic.
  expect(queries.length).toBeGreaterThan(100);
  await new Promise((r) => setTimeout(r, 500)); // let the last replication round finish
  queries = [];

  // 40 pings 50 ms apart: at least 2 s, about 100 batch rounds and 40 gossip rounds.
  const started = Date.now();
  for (let i = 0; i < 40; i++) {
    const res = await fetch(`${served.address}/v1/health/live`);
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 50));
  }
  expect(Date.now() - started).toBeGreaterThanOrEqual(2_000);
  expect(queries).toEqual([]);

  // And the readiness probe does query, which is why the pinger must not use it.
  await fetch(`${served.address}/v1/health/ready`);
  expect(queries.length).toBeGreaterThan(0);
});

it("resets over the wire: the Postgres wipe empties all four databases and a new log starts", async () => {
  const before = served.current();
  const firstLog = before.sequencer?.state.logId;
  const res = await fetch(`${served.address}/v1/demo/reset`, {
    method: "POST",
    headers: { authorization: `Bearer ${"r".repeat(40)}` },
  });
  expect(res.status).toBe(202);
  for (let i = 0; i < 800 && served.current() === before; i++) {
    await new Promise((r) => setTimeout(r, 25));
  }
  const now = served.current();
  expect(now).not.toBe(before);
  expect(queries.some((q) => q.includes("DROP SCHEMA public CASCADE"))).toBe(true);
  expect(now.sequencer?.state.logId).not.toBe(firstLog);
  expect(now.sequencer?.committed).toBe(49);
  for (const w of now.witnesses) expect(w.rules.accounts.size).toBe(8);
});
