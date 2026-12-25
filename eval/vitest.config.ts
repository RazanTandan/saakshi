import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // The CLI and the two child processes run outside the test process (`pnpm eval` runs them).
      exclude: ["src/main.ts", "src/perf/server.ts", "src/perf/db-server.ts"],
      reporter: ["text", "text-summary"],
      // Many unreached branches are evidence wording for outcomes that did not occur (a defence
      // failing), and the full-run orchestration and browser timing only `pnpm eval` runs.
      thresholds: { lines: 90, statements: 90, functions: 85, branches: 65 },
    },
  },
});
