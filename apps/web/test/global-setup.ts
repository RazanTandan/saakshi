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
import { start } from "@saakshi/api/runtime";

declare module "vitest" {
  export interface ProvidedContext {
    apiBase: string;
    staff: { username: string; password: string; role: string }[];
    keyFiles: Record<string, string>;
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
  };
  for (const id of WITNESSES) env[`DATABASE_URL_W_${id.toUpperCase()}`] = "pglite:memory";
  const running = await start(env);
  const address = await running.app.listen({ port: 0, host: "127.0.0.1" });

  project.provide("apiBase", address);
  project.provide("staff", net.staff);
  project.provide("keyFiles", keyFiles);

  return async () => {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  };
}
