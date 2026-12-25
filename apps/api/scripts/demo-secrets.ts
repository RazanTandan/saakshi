/**
 * Fresh secrets for the public demo (ADR-0017), as KEY=value lines.
 *
 *   pnpm demo:secrets                 print them, to paste into Render's environment settings
 *   pnpm demo:secrets --write-local   write .local/demo.env (gitignored) for `pnpm demo`,
 *                                     unless it exists; local databases are PGlite in .local/db-demo
 *
 * The values are printed once and stored nowhere else. DEMO_RESET_TOKEN also goes into the
 * GitHub repository secrets, for the nightly reset.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";

const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
const secrets: [string, string][] = [
  ["SEQUENCER_SECRET_KEY", b64u(ed25519.utils.randomSecretKey())],
  ["WITNESS_SECRET_KEY_REGULATOR", b64u(ed25519.utils.randomSecretKey())],
  ["WITNESS_SECRET_KEY_AUDITOR", b64u(ed25519.utils.randomSecretKey())],
  ["WITNESS_SECRET_KEY_FEDERATION", b64u(ed25519.utils.randomSecretKey())],
  ["PII_ENC_KEY", b64u(randomBytes(32))],
  ["PII_HMAC_KEY", b64u(randomBytes(32))],
  ["DEMO_SEED", b64u(randomBytes(32))],
  ["DEMO_RESET_TOKEN", b64u(randomBytes(32))],
];
const lines = (pairs: [string, string][]) => pairs.map(([k, v]) => `${k}=${v}`).join("\n");

if (process.argv.includes("--write-local")) {
  const file = fileURLToPath(new URL("../../../.local/demo.env", import.meta.url));
  if (existsSync(file)) process.exit(0);
  mkdirSync(fileURLToPath(new URL("../../../.local/", import.meta.url)), { recursive: true });
  const local: [string, string][] = [
    ["MODE", "cohosted"],
    ["DEMO_MODE", "true"],
    ["SECURE_COOKIES", "false"],
    ["PUBLIC_ORIGIN", "http://localhost:3000"],
    ["DATABASE_URL_COOP", "pglite:.local/db-demo/coop"],
    ["DATABASE_URL_W_REGULATOR", "pglite:.local/db-demo/w_regulator"],
    ["DATABASE_URL_W_AUDITOR", "pglite:.local/db-demo/w_auditor"],
    ["DATABASE_URL_W_FEDERATION", "pglite:.local/db-demo/w_federation"],
    ...secrets,
  ];
  writeFileSync(file, `${lines(local)}\n`, { mode: 0o600 });
  process.stdout.write("wrote .local/demo.env\n");
} else {
  process.stdout.write(`${lines(secrets)}\n`);
}
