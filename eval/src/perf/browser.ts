/**
 * The member portal in a real browser with the CPU slowed down: the built portal, served by the
 * co-hosted server's regulator witness, verifying the busy member's account. Timed from the
 * click on "Check my account" to the verdict. Locally the installed Microsoft Edge is used (as
 * in the e2e tests); E2E_BROWSER=chromium uses Playwright's Chromium.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { chromium } from "@playwright/test";
import { percentile, type Server } from "./live.ts";

export const PORTAL_DIST = fileURLToPath(new URL("../../../apps/web/dist-portal", import.meta.url));

export interface BrowserResult {
  cpuSlowdown: number;
  runs: number;
  verifyMs: { p50: number; max: number };
  verdict: string;
}

export async function measurePortalInBrowser(
  server: Server,
  code: string,
  opts: { cpuSlowdown: number; runs: number },
): Promise<BrowserResult> {
  const channel = process.env["E2E_BROWSER"] === "chromium" ? undefined : "msedge";
  const browser = await chromium.launch(channel === undefined ? {} : { channel });
  try {
    const times: number[] = [];
    let verdict = "";
    for (let i = 0; i < opts.runs; i++) {
      const page = await browser.newPage();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: opts.cpuSlowdown });
      await page.goto(`${server.base}/w/regulator/portal/`);
      await page.getByLabel("Backup code from your card").fill(code);
      const t0 = Date.now();
      await page.getByRole("button", { name: "Check my account" }).click();
      const v = page.getByTestId("verdict");
      await v.waitFor({ state: "visible", timeout: 120_000 });
      times.push(Date.now() - t0);
      verdict = (await v.textContent()) ?? "";
      await page.close();
    }
    return {
      cpuSlowdown: opts.cpuSlowdown,
      runs: opts.runs,
      verifyMs: { p50: percentile(times, 50), max: Math.max(...times) },
      verdict,
    };
  } finally {
    await browser.close();
  }
}

export interface BundleResult {
  /** JavaScript the portal page loads (its script and preloaded modules), gzip level 9. */
  portalJsGzipBytes: number;
  portalJsBytes: number;
  files: string[];
}

/** Sizes of the JS the built portal page references; null if the portal has not been built. */
export function portalBundle(dist = PORTAL_DIST): BundleResult | null {
  let html: string;
  try {
    html = readFileSync(join(dist, "portal.html"), "utf8");
  } catch {
    return null;
  }
  const refs = [...html.matchAll(/(?:src|href)="([^"]+\.js)"/g)].map((m) => m[1] ?? "");
  const files = [...new Set(refs)].map((r) =>
    join(dist, r.replace(/^\.?\//, "").replace(/^.*?assets\//, "assets/")),
  );
  let raw = 0;
  let gz = 0;
  for (const f of files) {
    const b = readFileSync(f);
    raw += b.length;
    gz += gzipSync(b, { level: 9 }).length;
  }
  return {
    portalJsGzipBytes: gz,
    portalJsBytes: raw,
    files: files.map((f) => f.slice(dist.length + 1)),
  };
}

/** True when dist-portal exists and has a portal.html. */
export function portalBuilt(dist = PORTAL_DIST): boolean {
  try {
    return (
      statSync(join(dist, "portal.html")).isFile() && readdirSync(join(dist, "assets")).length > 0
    );
  } catch {
    return false;
  }
}
