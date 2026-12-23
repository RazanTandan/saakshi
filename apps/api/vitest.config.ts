import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests boot 4 in-process Postgres databases (PGlite) each.
    testTimeout: 30_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // connectPostgres() needs a real Postgres server; tests run on PGlite (see ADR-0010).
      // main.ts only listens and handles signals; start() itself is tested (test/runtime.test.ts).
      exclude: ["src/db/index.ts", "src/main.ts"],
      reporter: ["text", "text-summary"],
      // A ratchet just under the measured values (ADR-0012); Spec 06 asks apps for >= 70%.
      // Uncovered code is mostly defensive fallbacks and Postgres-only paths.
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 80 },
    },
  },
});
