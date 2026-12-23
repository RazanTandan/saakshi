import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      // connectPostgres() needs a real Postgres server; tests run on PGlite (see ADR-0010).
      exclude: ["src/db/index.ts"],
      reporter: ["text", "text-summary"],
      // Branches are gated lower than the pure packages: the remaining ones are defensive
      // fallbacks (malformed stored JSON, `?? []` on proofs that cannot be null after checks).
      thresholds: { lines: 95, statements: 95, functions: 95, branches: 85 },
    },
  },
});
