/**
 * Generates a fresh local network (dev only; outputs are gitignored):
 *   config/network.json      public: log id, keys, witness URLs, quorum, genesis hash
 *   .local/secrets.json      sequencer + witness signing keys, witness operator tokens, PII keys
 *   .local/genesis.json      the signed GENESIS entry (seal it within 10 minutes: Spec 02 §3)
 *   .local/staff.json        coop staff logins (random passwords)
 *   .local/keys/<person>.json  staff signing keys (the web app will keep these in the browser, M5)
 *
 * Usage: pnpm setup:local [--mode cohosted|compose] [--origin http://localhost:3000] [--force]
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { generateLocalNetwork } from "../src/local-network.ts";

const args = process.argv.slice(2);
const opt = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? (args[i + 1] ?? fallback) : fallback;
};
const mode = opt("mode", "cohosted");
if (mode !== "cohosted" && mode !== "compose") {
  console.error("--mode must be cohosted or compose");
  process.exit(1);
}
const origin = opt("origin", "http://localhost:3000").replace(/\/$/, "");
const root = new URL("../../../", import.meta.url);
const at = (p: string) => fileURLToPath(new URL(p, root));

if (existsSync(at(".local/secrets.json")) && !args.includes("--force")) {
  console.error("A local network already exists (.local/secrets.json). Use --force to replace it");
  console.error("(and delete .local/db so the databases start empty).");
  process.exit(1);
}

const net = generateLocalNetwork({ mode, origin });
for (const [path, value] of Object.entries(net.files)) {
  mkdirSync(dirname(at(path)), { recursive: true });
  writeFileSync(at(path), `${JSON.stringify(value, null, 2)}\n`);
}

console.warn(
  `Created log ${net.logId} (${mode}). Start within 10 minutes: GENESIS must be sealed promptly.`,
);
console.warn("Staff logins (also in .local/staff.json):");
for (const s of net.staff)
  console.warn(`  ${s.username.padEnd(10)} ${s.role.padEnd(8)} ${s.password}`);
