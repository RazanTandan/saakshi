/** The performance pipeline end to end on a tiny history (the numbers themselves are not judged). */
import { rmSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildHistory } from "../src/perf/history.ts";
import { timeSequencerBoot, timeWitnessBoot } from "../src/perf/index.ts";
import { DbServer, measureLoad, measureReads, percentile, Server } from "../src/perf/live.ts";
import { portalBundle } from "../src/perf/browser.ts";
import { renderMarkdown } from "../src/report.ts";

describe("performance pipeline", () => {
  it("percentile picks the nearest rank", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([5, 1, 3, 2, 4], 95)).toBe(5);
    expect(percentile([], 50)).toBeNaN();
  });

  it("builds a history, boots on it, serves it over Postgres, and measures reads and load", async () => {
    const h = await buildHistory({
      members: 6,
      days: 2,
      perMemberPerDay: 2,
      busyEntries: 10,
      seed: 3,
    });
    try {
      expect(h.size).toBeGreaterThan(30);
      expect(await timeSequencerBoot(h)).toBeGreaterThan(0);
      expect(await timeWitnessBoot(h, "auditor")).toBeGreaterThan(0);
      const db = await DbServer.start(h);
      const server = await Server.start(h, db.env);
      try {
        const reads = await measureReads(server, h, 3);
        expect(reads.busyAccount.entries).toBeGreaterThanOrEqual(14);
        expect(reads.treeSize).toBe(h.size);
        const load = await measureLoad(server, h, 10, 2);
        expect(load.committed).toBe(20);
        expect(load.rejected).toBe(0);
        const md = renderMarkdown({
          env: {
            generatedAt: "t",
            mode: "quick",
            commit: "c",
            node: "n",
            os: "o",
            cpu: "c",
            memoryGb: 1,
          },
          attacks: null,
          perf: {
            scale: {
              members: 6,
              days: 2,
              entries: h.size,
              busyEntries: 10,
              fillSeconds: 1,
              sequencerBootMs: 1,
              witnessBootMs: 1,
              serverBootMs: server.bootMs,
              serverRssAfterBootMb: server.bootRssMb,
              dbRssMb: await db.rssMb(),
            },
            load,
            reads,
            browser: { skipped: "test" },
            bundle: portalBundle(),
          },
        });
        expect(md).toContain("Submit → committed latency");
        expect(md).toContain("not measured: test");
      } finally {
        await server.stop();
        await db.stop();
      }
    } finally {
      rmSync(h.dir, { recursive: true, force: true });
    }
  }, 300_000);
});
