/**
 * The member portal is built separately from the staff app: witnesses serve it under their own
 * prefix (`/w/regulator/portal/` co-hosted, `/portal/` standalone), so its asset URLs are
 * relative (`base: "./"`), and it contains none of the staff app's code.
 */
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  base: "./",
  build: {
    target: "es2022",
    sourcemap: true,
    outDir: "dist-portal",
    rolldownOptions: { input: "portal.html" },
  },
});
