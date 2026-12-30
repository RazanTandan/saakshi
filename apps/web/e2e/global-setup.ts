/**
 * Starts a fresh co-hosted Saakshi network (API, sequencer, 3 witnesses on in-memory PGlite)
 * that also serves the built web app (apps/web/dist) from its own origin, as in production.
 * Staff passwords and key files go to a temporary state file the tests read (e2e/state.ts).
 */
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { generateLocalNetwork, WITNESSES } from "@saakshi/api/local-network";
import { start } from "@saakshi/api/runtime";
import { E2E_PORT } from "./state.ts";

export default async function globalSetup(): Promise<() => Promise<void>> {
  const webRoot = fileURLToPath(new URL("../dist", import.meta.url));
  if (!existsSync(join(webRoot, "index.html"))) {
    throw new Error("apps/web/dist is missing: run `pnpm --filter @saakshi/web build` first");
  }
  const net = generateLocalNetwork({ mode: "cohosted", origin: `http://127.0.0.1:${E2E_PORT}` });
  const dir = mkdtempSync(join(tmpdir(), "saakshi-e2e-"));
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
    BATCH_INTERVAL_MS: "50",
    GOSSIP_INTERVAL_MS: "3600000",
    SECURE_COOKIES: "false",
    WEB_ROOT: webRoot,
    INTENT_LIMIT_PER_KEY: "10000",
    LOGIN_LIMIT_PER_IP: "10000",
    WITNESS_READ_LIMIT_PER_IP: "100000",
  };
  for (const id of WITNESSES) env[`DATABASE_URL_W_${id.toUpperCase()}`] = "pglite:memory";
  const running = await start(env);
  await running.app.listen({ port: E2E_PORT, host: "127.0.0.1" });

  const stateFile = join(dir, "e2e-state.json");
  writeFileSync(stateFile, JSON.stringify({ staff: net.staff, keyFiles }));
  // Workers inherit the environment set here.
  process.env["SAAKSHI_E2E_STATE"] = stateFile;

  return async () => {
    await running.close();
    rmSync(dir, { recursive: true, force: true });
  };
}
