/** The deployment profile (step 9.5): a small run, end to end, and its report. */
import { expect, it } from "vitest";
import { renderDeployMarkdown } from "../src/deploy.ts";
import { runDemoProfile } from "../src/perf/demo.ts";

it("boots a fresh demo, takes visitor entries, restarts, and reports projections", async () => {
  const profile = await runDemoProfile({ entries: 10, ratePerSec: 10 });
  expect(profile.freshBoot.entries).toBe(49);
  expect(profile.restartBoot.entries).toBe(59);
  expect(profile.traffic.p95LatencyMs).toBeGreaterThan(0);
  expect(profile.traffic.peakRssMb).toBeGreaterThan(50);
  expect(profile.projection.restartBootMs).toBeCloseTo(profile.restartBoot.cpuMs / 0.1);
  const md = renderDeployMarkdown({
    env: { generatedAt: "now", commit: "abc", node: "24", os: "x", cpu: "y", memoryGb: 1 },
    profile,
  });
  expect(md).toContain("A projection, not a measurement");
  expect(md).toContain("| Boot after a restart (replays the day's log) | 59 |");
}, 180_000);
