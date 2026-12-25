/**
 * The member portal and the oversight app are built separately from the staff app: witnesses
 * serve them under their own prefix (`/w/regulator/portal/` co-hosted, `/portal/` and
 * `/oversight/` standalone), so their asset URLs are relative (`base: "./"`), and they contain
 * none of the coop-served staff app's code.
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
    rolldownOptions: { input: ["portal.html", "oversight.html"] },
  },
});
