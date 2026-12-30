/**
 * Process wiring (src/runtime.ts): every run mode boots from generated config files, the way
 * main.ts runs it, on embedded PGlite.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_POLICY } from "@saakshi/shared";
import { generateLocalNetwork, WITNESSES } from "../src/local-network.ts";
import { ConfigurationError, loadSecrets, start, type Env, type Running } from "../src/runtime.ts";

const dirs: string[] = [];
const running: Running[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function writeNetwork(net: ReturnType<typeof generateLocalNetwork>): { dir: string; env: Env } {
  const dir = mkdtempSync(join(tmpdir(), "saakshi-rt-"));
  dirs.push(dir);
  for (const [path, value] of Object.entries(net.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(value));
  }
  const env: Env = {
    NETWORK_CONFIG: join(dir, "config/network.json"),
    SECRETS_FILE: join(dir, ".local/secrets.json"),
    GENESIS_FILE: join(dir, ".local/genesis.json"),
    STAFF_FILE: join(dir, ".local/staff.json"),
    LOG_LEVEL: "silent",
    BATCH_INTERVAL_MS: "20",
    GOSSIP_INTERVAL_MS: "3600000",
  };
  for (const id of WITNESSES) env[`DATABASE_URL_W_${id.toUpperCase()}`] = "pglite:memory";
  return { dir, env };
}

/** A stand-in for apps/web/dist-portal. */
function portalDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "saakshi-portal-"));
  dirs.push(dir);
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "portal.html"), "<!doctype html><title>portal</title>");
  return dir;
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function ready(r: Running): Promise<Record<string, unknown>> {
  return (await r.app.inject({ url: "/v1/health/ready" })).json<Record<string, unknown>>();
}

describe("generateLocalNetwork", () => {
  it("defaults the sequencer URL to the origin and the policy to DEFAULT_POLICY", () => {
    const net = generateLocalNetwork({ mode: "cohosted", origin: "http://x.test" });
    expect(net.files["config/network.json"]).toMatchObject({ sequencerUrl: "http://x.test" });
    const genesis = net.files[".local/genesis.json"] as { signed: { body: { policy: unknown } } };
    expect(genesis.signed.body.policy).toEqual(DEFAULT_POLICY);
  });

  it("takes an explicit sequencer URL and policy (tests shorten time-locks)", () => {
    const policy = {
      ...DEFAULT_POLICY,
      governance: { ...DEFAULT_POLICY.governance, timelockSec: 5 },
    };
    const net = generateLocalNetwork({
      mode: "compose",
      origin: "http://x.test",
      sequencerUrl: "http://127.0.0.1:9999",
      policy,
    });
    expect(net.files["config/network.json"]).toMatchObject({
      sequencerUrl: "http://127.0.0.1:9999",
    });
    const genesis = net.files[".local/genesis.json"] as { signed: { body: { policy: unknown } } };
    expect(genesis.signed.body.policy).toEqual(policy);
  });
});

describe("runtime", () => {
  it("cohosted: seals GENESIS, seeds staff, mounts the witnesses and survives a restart", async () => {
    const net = generateLocalNetwork({ mode: "cohosted", origin: "http://localhost:3000" });
    const { dir, env } = writeNetwork(net);
    env["DATABASE_URL_COOP"] = `pglite:${join(dir, "db/coop")}`;
    env["SECURE_COOKIES"] = "false";

    const first = await start(env);
    running.push(first);
    await until(async () => (await ready(first))["committedSize"] === 1, "GENESIS to commit");
    const witnessCp = await first.app.inject({ url: "/w/regulator/v1/checkpoint" });
    expect(witnessCp.statusCode).toBe(200);

    const teller = net.staff.find((s) => s.role === "TELLER");
    const login = await first.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { username: teller?.username, password: teller?.password },
    });
    expect(login.statusCode).toBe(200);
    expect(String(login.headers["set-cookie"])).not.toContain("Secure");
    await first.close();
    running.splice(0);

    // The cooperative database is on disk: the log and the staff survive. The witnesses in
    // memory start empty: their old cosignatures are still stored on the sequencer's head
    // checkpoint, but they report size 0 and must be caught up again (sequencer lacksHead).
    const second = await start(env);
    running.push(second);
    expect((await ready(second))["size"]).toBe(1);
    await until(
      async () =>
        ((await ready(second))["witnesses"] as { size: number }[]).every((w) => w.size === 1),
      "the witnesses to catch up",
    );
    const again = await second.app.inject({
      method: "POST",
      url: "/v1/auth/login",
      payload: { username: teller?.username, password: teller?.password },
    });
    expect(again.statusCode).toBe(200);
  });

  it("sequencer and witness modes talk over HTTP", async () => {
    const base = 41_000 + Math.floor(Math.random() * 2000);
    const witnessUrls = Object.fromEntries(
      WITNESSES.map((id, i) => [id, `http://127.0.0.1:${String(base + i)}`]),
    );
    const net = generateLocalNetwork({
      mode: "compose",
      origin: "http://localhost:3000",
      witnessUrls,
    });
    const { env } = writeNetwork(net);
    env["PORTAL_ROOT"] = portalDir();

    for (const [i, id] of WITNESSES.entries()) {
      const w = await start({
        ...env,
        MODE: "witness",
        WITNESS_ID: id,
        DATABASE_URL: "pglite:memory",
      });
      running.push(w);
      await w.app.listen({ port: base + i, host: "127.0.0.1" });
    }
    const api = await start({ ...env, MODE: "sequencer", DATABASE_URL_COOP: "pglite:memory" });
    running.push(api);
    await until(
      async () => (await ready(api))["committedSize"] === 1,
      "GENESIS to commit over HTTP",
    );
    const res = await fetch(`http://127.0.0.1:${String(base)}/v1/checkpoint`);
    expect(res.status).toBe(200);
    // A standalone witness serves the portal at /portal/, allowed to reach every witness.
    const page = await fetch(`http://127.0.0.1:${String(base)}/portal/`);
    expect(page.status).toBe(200);
    const csp = page.headers.get("content-security-policy") ?? "";
    for (const url of Object.values(witnessUrls)) expect(csp).toContain(url);
    const cfg = (await (await fetch(`http://127.0.0.1:${String(base + 1)}/v1/network`)).json()) as {
      self: string;
      witnesses: { url: string }[];
    };
    expect(cfg.self).toBe("auditor");
    // Standalone, the dashboard endpoints answer only this witness's own operator token.
    const tokens = (
      net.files[".local/secrets.json"] as { witnessOperatorTokens: Record<string, string> }
    ).witnessOperatorTokens;
    const alerts = async (token?: string) =>
      (
        await fetch(`http://127.0.0.1:${String(base + 1)}/v1/alerts`, {
          headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
        })
      ).status;
    expect(await alerts()).toBe(401);
    expect(await alerts(tokens["regulator"])).toBe(401);
    expect(await alerts(tokens["auditor"])).toBe(200);
    expect(cfg.witnesses.map((w) => w.url)).toEqual(Object.values(witnessUrls));
  });

  it("cohosted: every witness serves the portal, with relative witness URLs", async () => {
    const { env } = writeNetwork(
      generateLocalNetwork({ mode: "cohosted", origin: "http://x.test" }),
    );
    const r = await start({
      ...env,
      DATABASE_URL_COOP: "pglite:memory",
      PORTAL_ROOT: portalDir(),
      WEB_ROOT: "off",
    });
    running.push(r);
    for (const id of WITNESSES) {
      expect((await r.app.inject({ url: `/w/${id}/portal/` })).statusCode).toBe(200);
    }
    const cfg = (await r.app.inject({ url: "/w/regulator/v1/network" })).json<{
      witnesses: { url: string }[];
      sequencerUrl: string;
    }>();
    expect(cfg.witnesses.map((w) => w.url)).toEqual(WITNESSES.map((id) => `/w/${id}`));
    expect(cfg.sequencerUrl).toBe(""); // the oversight app submits to its own origin
    const off = await start({ ...env, DATABASE_URL_COOP: "pglite:memory", PORTAL_ROOT: "off" });
    running.push(off);
    expect((await off.app.inject({ url: "/w/regulator/portal/" })).statusCode).toBe(404);
  });

  it("refuses bad configuration with a ConfigurationError", async () => {
    const net = generateLocalNetwork({ mode: "cohosted", origin: "http://localhost:3000" });
    const { env } = writeNetwork(net);
    await expect(start({ ...env, MODE: "witness" })).rejects.toThrow(/WITNESS_ID/);
    await expect(start({ ...env, MODE: "nope" })).rejects.toThrow(ConfigurationError);
    const witness = {
      ...env,
      MODE: "witness",
      WITNESS_ID: "auditor",
      DATABASE_URL: "pglite:memory",
    };
    await expect(start({ ...witness, WITNESS_OPERATOR_TOKEN_AUDITOR: "short" })).rejects.toThrow(
      /WITNESS_OPERATOR_TOKEN_AUDITOR must be at least 32 characters/,
    );
    await expect(start({ ...witness, WITNESS_READ_LIMIT_PER_IP: "0" })).rejects.toThrow(
      /WITNESS_READ_LIMIT_PER_IP must be a positive whole number/,
    );
    await expect(
      start({ ...env, DATABASE_URL_COOP: "pglite:memory", PII_ENC_KEY: "c2hvcnQ" }),
    ).rejects.toThrow(/PII_ENC_KEY must be 32 bytes/);
    await expect(
      start({ ...env, DATABASE_URL_COOP: "pglite:memory", SEQUENCER_SECRET_KEY: "not base64!" }),
    ).rejects.toThrow(/SEQUENCER_SECRET_KEY must be base64url/);
  });

  it("lets environment variables override the secrets file", () => {
    const net = generateLocalNetwork({ mode: "cohosted", origin: "http://localhost:3000" });
    const { env } = writeNetwork(net);
    const s = loadSecrets({
      ...env,
      WITNESS_SECRET_KEY_AUDITOR: "from-env",
      WITNESS_OPERATOR_TOKEN_AUDITOR: "token-from-env",
      PII_HMAC_KEY: "h",
    });
    expect(s.witnessOperatorTokens?.["auditor"]).toBe("token-from-env");
    expect(s.witnessOperatorTokens?.["regulator"]).toBeTypeOf("string");
    expect(s.witnessSecretKeys?.["auditor"]).toBe("from-env");
    expect(s.witnessSecretKeys?.["regulator"]).toBeTypeOf("string");
    expect(s.piiHmacKey).toBe("h");
    expect(loadSecrets({ SECRETS_FILE: join(tmpdir(), "missing-saakshi.json") })).toMatchObject({
      sequencerSecretKey: undefined,
    });
  });
});
