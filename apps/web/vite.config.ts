import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

// The API serves the built app from its own origin (apps/api/src/http/web.ts). In development
// the Vite server proxies API calls to a local `pnpm start`.
const api = process.env["SAAKSHI_API"] ?? "http://127.0.0.1:3000";

export default defineConfig({
  plugins: [react()],
  build: { target: "es2022", sourcemap: true },
  server: {
    port: 5173,
    proxy: { "/v1": api, "/w": api },
  },
  test: {
    environment: "jsdom",
    include: ["test/**/*.test.{ts,tsx}"],
    setupFiles: ["test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/main.tsx"],
      reporter: ["text", "text-summary"],
    },
  },
});
