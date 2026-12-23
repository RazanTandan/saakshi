/**
 * End-to-end tests (step 5.6): a real browser against a real co-hosted network that serves the
 * built app (e2e/global-setup.ts). Locally the installed Microsoft Edge is used, so no browser
 * download is needed; CI installs Playwright's Chromium (E2E_BROWSER=chromium).
 */
import { defineConfig, devices } from "@playwright/test";
import { E2E_PORT } from "./e2e/state.ts";

const channel = process.env["E2E_BROWSER"] === "chromium" ? undefined : "msedge";

export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  // One shared ledger; the journeys are long and sequential by nature.
  workers: 1,
  fullyParallel: false,
  forbidOnly: process.env["CI"] !== undefined,
  retries: 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  reporter: process.env["CI"] === undefined ? "list" : [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: `http://127.0.0.1:${String(E2E_PORT)}`,
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
    ...(channel === undefined ? {} : { channel }),
  },
});
