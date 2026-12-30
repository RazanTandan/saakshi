import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Integration tests boot 4 in-process Postgres databases (PGlite) each. One boot takes about
    // 10 s alone on the development machine but went past 30 s under coverage with the other test
    // files running in parallel, so the limit is generous; a hang still fails.
    testTimeout: 90_000,
    hookTimeout: 90_000,
    // One file can use about 3 GB (several networks of 4 databases each). A worker per core used up
    // an 8 GB machine, and tests then timed out; two workers run the suite in about 4 minutes.
    maxWorkers: 2,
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
