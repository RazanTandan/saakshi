/**
 * Process entry point. Configuration comes from the environment (see docs/runbook.md):
 *   MODE=cohosted   API + 3 witnesses in one process (the $0 public demo, ADR-0007)
 *   MODE=sequencer  API only; witnesses over HTTP (separated stack)
 *   MODE=witness    one witness (WITNESS_ID)
 *   DEMO_MODE=true  with MODE=cohosted: the public demo (personas, nightly reset; ADR-0017)
 * Run: node apps/api/src/main.ts   (Node 24 runs the TypeScript sources directly)
 */
import { ConfigurationError, serve } from "./runtime.ts";

const env = process.env;
try {
  const port = Number(env["PORT"] ?? (env["MODE"] === "witness" ? 4100 : 3000));
  const served = await serve(env, { port, host: env["HOST"] ?? "127.0.0.1" }, (err) => {
    // A demo reset that cannot start again: exit, so the host restarts the container.
    console.error("saakshi: restart after demo reset failed:", err);
    process.exit(1);
  });
  const log = served.current().app.log;
  log.info({ address: served.address, mode: env["MODE"] ?? "cohosted" }, "saakshi started");
  const stop = (signal: string) => {
    served.current().app.log.info({ signal }, "shutting down");
    void served.close().then(() => process.exit(0));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
} catch (err) {
  const message = err instanceof Error ? err.message : String(err);
  const code = (err as { code?: unknown }).code;
  console.error(
    `saakshi failed to start${typeof code === "string" ? ` (${code})` : ""}: ${message}`,
  );
  if (message.includes("stale-or-future")) {
    console.error(
      "The GENESIS entry is older than 10 minutes. Run: pnpm setup:local --force (and delete .local/db).",
    );
  }
  if (err instanceof ConfigurationError) process.exitCode = 2;
  else process.exitCode = 1;
}
