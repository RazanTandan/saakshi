/**
 * Starts one real co-hosted Saakshi network for the whole web test run (API, sequencer and 3
 * witnesses on in-memory PGlite), listening on a local port. It runs in plain Node, outside
 * jsdom. Component tests talk to it over HTTP (test/client.ts), so the UI is tested against
 * the real API, rules and witnesses, not a mock.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestProject } from "vitest/node";
import { generateLocalNetwork, WITNESSES } from "@saakshi/api/local-network";
import { serve, start } from "@saakshi/api/runtime";
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";

declare module "vitest" {
  export interface ProvidedContext {
    apiBase: string;
    staff: { username: string; password: string; role: string }[];
    keyFiles: Record<string, string>;
    /** A second server, in DEMO_MODE (ADR-0017). */
    demoBase: string;
  }
}

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const net = generateLocalNetwork({ mode: "cohosted", origin: "http://localhost" });
  const dir = mkdtempSync(join(tmpdir(), "saakshi-web-"));
  const keyFiles: Record<string, string> = {};
  for (const [path, value] of Object.entries(net.files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), JSON.stringify(value));
    const m = /^\.local\/keys\/(.+)\.json$/.exec(path);
    if (m?.[1] !== undefined) keyFiles[m[1]] = JSON.stringify(value);
  }
  const env: Record<string, string> = {
    NETWORK_CONFIG: join(dir, "config/network.json"),
    SECRETS_FILE: join(dir, ".local/secrets.json"),
    GENESIS_FILE: join(dir, ".local/genesis.json"),
    STAFF_FILE: join(dir, ".local/staff.json"),
    DATABASE_URL_COOP: "pglite:memory",
    LOG_LEVEL: "silent",
    BATCH_INTERVAL_MS: "20",
    GOSSIP_INTERVAL_MS: "3600000",
    SECURE_COOKIES: "false",
    WEB_ROOT: "off",
    PORTAL_ROOT: "off",
    INTENT_LIMIT_PER_KEY: "10000",
    LOGIN_LIMIT_PER_IP: "10000",
    WITNESS_READ_LIMIT_PER_IP: "100000",
  };
  for (const id of WITNESSES) env[`DATABASE_URL_W_${id.toUpperCase()}`] = "pglite:memory";
  const running = await start(env);
  const address = await running.app.listen({ port: 0, host: "127.0.0.1" });

  // The public demo: secrets from the environment, no files, its own in-memory databases.
  const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
  const demoEnv: Record<string, string> = {
    MODE: "cohosted",
    DEMO_MODE: "true",
    DEMO_SEED: b64u(randomBytes(32)),
    DEMO_RESET_TOKEN: b64u(randomBytes(32)),
    SECRETS_FILE: join(dir, "none.json"),
    SEQUENCER_SECRET_KEY: b64u(ed25519.utils.randomSecretKey()),
    PII_ENC_KEY: b64u(randomBytes(32)),
    PII_HMAC_KEY: b64u(randomBytes(32)),
    DATABASE_URL_COOP: "pglite:memory",
    LOG_LEVEL: "silent",
    BATCH_INTERVAL_MS: "20",
    GOSSIP_INTERVAL_MS: "3600000",
    SECURE_COOKIES: "false",
    WEB_ROOT: "off",
    PORTAL_ROOT: "off",
  };
  for (const id of WITNESSES) {
    demoEnv[`WITNESS_SECRET_KEY_${id.toUpperCase()}`] = b64u(ed25519.utils.randomSecretKey());
    demoEnv[`DATABASE_URL_W_${id.toUpperCase()}`] = "pglite:memory";
  }
  const demo = await serve(demoEnv, { port: 0, host: "127.0.0.1" });

  project.provide("apiBase", address);
  project.provide("demoBase", demo.address);
  project.provide("staff", net.staff);
  project.provide("keyFiles", keyFiles);

  return async () => {
    await demo.close();
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  };
}
