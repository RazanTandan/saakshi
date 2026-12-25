/**
 * The public demo (ADR-0017): DEMO_MODE boots with no config files, seeds a fresh log through the
 * real sequencer and witnesses, signs personas in, and resets to a new log in-process.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@saakshi/shared";
import {
  demoLogId,
  demoPolicy,
  DEMO_TIMELOCK_SEC,
  personaKey,
  wipeDatabase,
} from "../src/demo/network.ts";
import { demoCards } from "../src/demo/seed.ts";
import { WITNESSES } from "../src/local-network.ts";
import { ConfigurationError, serve, start, type Env, type Served } from "../src/runtime.ts";

const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
const key = () => b64u(ed25519.utils.randomSecretKey());
const TOKEN = "t".repeat(40);

const dirs: string[] = [];
const servers: Served[] = [];
afterEach(async () => {
  for (const s of servers.splice(0)) await s.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A demo environment as Render would have it: secrets in env vars, no files. */
function demoEnv(): { env: Env; seed: Uint8Array } {
  const dir = mkdtempSync(join(tmpdir(), "saakshi-demo-"));
  dirs.push(dir);
  const seed = randomBytes(32);
  const env: Env = {
    MODE: "cohosted",
    DEMO_MODE: "true",
    DEMO_SEED: b64u(seed),
    DEMO_RESET_TOKEN: TOKEN,
    PUBLIC_ORIGIN: "https://demo.example/",
    SECRETS_FILE: join(dir, "none.json"),
    SEQUENCER_SECRET_KEY: key(),
    PII_ENC_KEY: key(),
    PII_HMAC_KEY: key(),
    DATABASE_URL_COOP: `pglite:${join(dir, "coop")}`,
    LOG_LEVEL: "silent",
    BATCH_INTERVAL_MS: "20",
    GOSSIP_INTERVAL_MS: "3600000",
    WEB_ROOT: "off",
    PORTAL_ROOT: "off",
    SECURE_COOKIES: "false",
  };
  for (const id of WITNESSES) {
    env[`WITNESS_SECRET_KEY_${id.toUpperCase()}`] = key();
    env[`DATABASE_URL_W_${id.toUpperCase()}`] = `pglite:${join(dir, `w_${id}`)}`;
  }
  return { env, seed };
}

async function serveDemo(env: Env): Promise<Served> {
  const s = await serve(env, { port: 0, host: "127.0.0.1" });
  servers.push(s);
  return s;
}

async function getJson<T>(s: Served, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${s.address}${path}`, init);
  return (await res.json()) as T;
}

interface Config {
  logId: string;
  demoMode: boolean;
  witnesses: { id: string; url: string }[];
}

describe("demo identity", () => {
  it("names logs by Nepal time, to the second", () => {
    // 20:15 UTC is 02:00 the next day in Nepal (UTC+05:45).
    expect(demoLogId(new Date("2026-12-24T20:15:07Z"))).toBe("saakshi-demo-20261225-020007");
  });

  it("shortens only the time-locks", () => {
    const p = demoPolicy();
    expect(p.withdrawalTiers[2]?.timelockSec).toBe(DEMO_TIMELOCK_SEC);
    expect(p.loan.flaggedTimelockSec).toBe(DEMO_TIMELOCK_SEC);
    expect(p.governance.timelockSec).toBe(DEMO_TIMELOCK_SEC);
    expect({ ...p, withdrawalTiers: [], loan: {}, governance: {} }).toEqual({
      ...DEFAULT_POLICY,
      withdrawalTiers: [],
      loan: {},
      governance: {},
    });
  });

  it("derives the same persona keys and cards from the same seed, different from another seed", () => {
    const a = randomBytes(32);
    expect(personaKey(a, "teller1")).toEqual(personaKey(a, "teller1"));
    expect(personaKey(a, "teller1")).not.toEqual(personaKey(a, "teller2"));
    expect(personaKey(a, "teller1")).not.toEqual(personaKey(randomBytes(32), "teller1"));
    expect(demoCards(a)).toEqual(demoCards(a));
    expect(demoCards(a)[0]?.fallbackCode).not.toBe(demoCards(a)[1]?.fallbackCode);
  });

  it("refuses a demo that is not co-hosted or has a short reset token", async () => {
    const { env } = demoEnv();
    await expect(start({ ...env, MODE: "sequencer" })).rejects.toBeInstanceOf(ConfigurationError);
    await expect(start({ ...env, DEMO_RESET_TOKEN: "short" })).rejects.toBeInstanceOf(
      ConfigurationError,
    );
    await expect(start({ ...env, DEMO_SEED: undefined })).rejects.toBeInstanceOf(
      ConfigurationError,
    );
  });

  it("wipes a database, triggers and migrations journal included", async () => {
    const { env } = demoEnv();
    const s = await serveDemo(env);
    await s.close();
    servers.length = 0;
    await wipeDatabase(env["DATABASE_URL_COOP"] ?? "");
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite((env["DATABASE_URL_COOP"] ?? "").slice("pglite:".length));
    const tables = await db.query<{ n: number }>(
      "select count(*)::int as n from pg_tables where schemaname in ('public', 'drizzle')",
    );
    await db.close();
    expect(tables.rows[0]?.n).toBe(0);
  });
});

describe("demo server", () => {
  it("boots with no config files, seeds a fresh log, and every witness holds it", async () => {
    const { env, seed } = demoEnv();
    const s = await serveDemo(env);
    const config = await getJson<Config>(s, "/v1/config");
    expect(config.demoMode).toBe(true);
    expect(config.logId).toMatch(/^saakshi-demo-\d{8}-\d{6}$/);
    expect(config.witnesses.map((w) => w.url)).toEqual(
      WITNESSES.map((id) => `https://demo.example/w/${id}`),
    );

    const seq = s.current().sequencer;
    expect(seq?.committed).toBe(seq?.size);
    expect(seq?.size).toBe(49); // GENESIS + 8 × 4 account openings + 10 + 3 + 2 + 1
    const state = seq?.state;
    expect(state?.accounts.size).toBe(8);
    const open = [...(state?.proposals.values() ?? [])].filter((p) => p.status === "OPEN");
    expect(open.map((p) => p.action.type).sort()).toEqual(["LOAN_DISBURSE", "WITHDRAWAL"]);

    // Each witness replayed the same seed and agrees on every balance.
    for (const w of s.current().witnesses) {
      for (const [ref, a] of state?.accounts ?? []) {
        expect(w.rules.accounts.get(ref)?.balance).toBe(a.balance);
      }
    }
    // The first demo card's account is on the regulator's witness, with its proof.
    const card = demoCards(seed)[0];
    const view = await getJson<{ entries: unknown[] }>(
      s,
      `/w/regulator/v1/accounts/${card?.accountRef ?? ""}`,
    );
    expect(view.entries.length).toBeGreaterThan(3);

    const demo = await getJson<{ personas: { personId: string; app: string }[]; cards: unknown[] }>(
      s,
      "/v1/demo",
    );
    expect(demo.personas).toHaveLength(11);
    expect(demo.personas.find((p) => p.personId === "regulator1")?.app).toBe(
      "/w/regulator/oversight/",
    );
    expect(demo.cards).toEqual(
      demoCards(seed).map((c) => ({ fullName: c.fullName, fallbackCode: c.fallbackCode })),
    );
  });

  it("signs personas in: coop staff get a session and their key, oversight staff their key", async () => {
    const { env, seed } = demoEnv();
    const s = await serveDemo(env);
    const post = (path: string, body: unknown) =>
      fetch(`${s.address}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });

    const teller = await post("/v1/demo/login", { persona: "teller1" });
    expect(teller.status).toBe(200);
    const cookie = teller.headers.get("set-cookie") ?? "";
    expect(cookie).toMatch(/^saakshi_sid=/);
    const body = (await teller.json()) as {
      staff: { keyId: string };
      keyFile: { secretKey: string; keyId: string };
      app: string;
    };
    expect(body.staff.keyId).toBe("k_teller1");
    expect(body.keyFile.secretKey).toBe(b64u(personaKey(seed, "teller1")));
    expect(body.app).toBe("/");
    const me = await fetch(`${s.address}/v1/auth/me`, {
      headers: { cookie: cookie.split(";")[0] ?? "" },
    });
    expect(me.status).toBe(200);

    const regulator = await post("/v1/demo/login", { persona: "regulator1" });
    expect(regulator.headers.get("set-cookie")).toBeNull();
    expect(((await regulator.json()) as { app: string }).app).toBe("/w/regulator/oversight/");

    expect((await post("/v1/demo/login", { persona: "nobody" })).status).toBe(404);
    // Demo staff have no usable password.
    expect(
      (await post("/v1/auth/login", { username: "teller1", password: "x".repeat(12) })).status,
    ).toBe(401);
  });

  it("keeps its log across a restart, and a reset starts a new one", async () => {
    const { env } = demoEnv();
    const genesisOf = async (srv: Served) =>
      (
        await getJson<{ entries: { signed: { intentId: string; logId: string } }[] }>(
          srv,
          "/w/regulator/v1/entries?from=0&limit=1",
        )
      ).entries[0]?.signed;
    let s = await serveDemo(env);
    const first = await genesisOf(s);
    const size = s.current().sequencer?.size;
    await s.close();
    servers.length = 0;

    // Restart: same log, not seeded twice.
    s = await serveDemo(env);
    expect(await genesisOf(s)).toEqual(first);
    expect(s.current().sequencer?.size).toBe(size);

    const reset = (token: string) =>
      fetch(`${s.address}/v1/demo/reset`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
      });
    expect((await reset("wrong")).status).toBe(401);
    expect(s.current().sequencer?.size).toBe(size);

    const before = s.current();
    const ok = await reset(TOKEN);
    expect(ok.status).toBe(202);
    expect(((await ok.json()) as { previousLogId: string }).previousLogId).toBe(first?.logId);
    for (let i = 0; i < 800 && s.current() === before; i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(s.current()).not.toBe(before);

    // A new GENESIS, freshly seeded and committed, served on the same port.
    const second = await genesisOf(s);
    expect(second?.intentId).not.toBe(first?.intentId);
    expect((await getJson<Config>(s, "/v1/config")).logId).toBe(second?.logId);
    expect(s.current().sequencer?.committed).toBe(size);
  });
});
