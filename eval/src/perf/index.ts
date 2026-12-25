/** The performance half of `pnpm eval`: build the history, then measure the server on it. */
import { rmSync } from "node:fs";
import { base64urlnopad } from "@scure/base";
import {
  DrizzleSequencerStore,
  MIGRATIONS_DIR,
  Sequencer,
  sequencerSchema,
  type Db,
} from "@saakshi/api";
import { connect } from "@saakshi/api/runtime";
import {
  DrizzleStore,
  MIGRATIONS_DIR as WITNESS_MIGRATIONS,
  Witness,
  witnessSchema,
  type Db as WitnessDb,
} from "@saakshi/witness";
import type { PerfResult } from "../report.ts";
import { measurePortalInBrowser, portalBuilt, portalBundle } from "./browser.ts";
import { buildHistory, type History } from "./history.ts";
import { DbServer, measureLoad, measureReads, Server } from "./live.ts";

export const SCALE = {
  full: { members: 1000, days: 90, perMemberPerDay: 1.67, busyEntries: 500, loadSeconds: 300 },
  quick: { members: 100, days: 15, perMemberPerDay: 1.67, busyEntries: 500, loadSeconds: 20 },
} as const;

async function secrets(
  h: History,
): Promise<{ sequencerSecretKey: string; witnessSecretKeys: Record<string, string> }> {
  const { readFileSync } = await import("node:fs");
  return JSON.parse(readFileSync(h.env["SECRETS_FILE"] ?? "", "utf8")) as {
    sequencerSecretKey: string;
    witnessSecretKeys: Record<string, string>;
  };
}

/** `Sequencer.open` alone on the filled database (connection set up first, not timed). */
export async function timeSequencerBoot(h: History): Promise<number> {
  const conn = await connect<Db>(h.env["DATABASE_URL_COOP"] ?? "", MIGRATIONS_DIR, sequencerSchema);
  try {
    const s = await secrets(h);
    const t = performance.now();
    const seq = await Sequencer.open({
      network: h.network,
      secretKey: base64urlnopad.decode(s.sequencerSecretKey),
      store: new DrizzleSequencerStore(conn.db),
      witnesses: [],
    });
    const elapsed = performance.now() - t;
    if (seq.size !== h.size)
      throw new Error(`boot replayed ${String(seq.size)} of ${String(h.size)} entries`);
    seq.stop();
    return elapsed;
  } finally {
    await conn.close();
  }
}

/** `Witness.open` alone for one witness's filled database. */
export async function timeWitnessBoot(h: History, id: string): Promise<number> {
  const conn = await connect<WitnessDb>(
    h.env[`DATABASE_URL_W_${id.toUpperCase()}`] ?? "",
    WITNESS_MIGRATIONS,
    witnessSchema,
  );
  try {
    const s = await secrets(h);
    const t = performance.now();
    const w = await Witness.open({
      network: h.network,
      witnessId: id,
      secretKey: base64urlnopad.decode(s.witnessSecretKeys[id] ?? ""),
      store: new DrizzleStore(conn.db),
    });
    const elapsed = performance.now() - t;
    if (w.size !== h.size)
      throw new Error(`witness replayed ${String(w.size)} of ${String(h.size)} entries`);
    return elapsed;
  } finally {
    await conn.close();
  }
}

export async function runPerf(opts: {
  quick: boolean;
  browser: boolean;
  seed: number;
  onProgress: (line: string) => void;
}): Promise<PerfResult> {
  const scale = opts.quick ? SCALE.quick : SCALE.full;
  const log = opts.onProgress;
  log(`building the history: ${String(scale.members)} members × ${String(scale.days)} days`);
  const h = await buildHistory({
    ...scale,
    seed: opts.seed,
    onProgress: (l) => {
      log(`  ${l}`);
    },
  });
  try {
    log(`timing boot replays on ${String(h.size)} entries`);
    const sequencerBootMs = await timeSequencerBoot(h);
    log(`  sequencer: ${sequencerBootMs.toFixed(0)} ms`);
    const witnessBootMs = await timeWitnessBoot(h, "regulator");
    log(`  one witness: ${witnessBootMs.toFixed(0)} ms`);
    log("starting the databases (Postgres protocol, own process) and the co-hosted server");
    const db = await DbServer.start(h);
    const server = await Server.start(h, db.env);
    log(`  booted in ${server.bootMs.toFixed(0)} ms, ${server.bootRssMb.toFixed(0)} MB resident`);
    try {
      log("reads");
      const reads = await measureReads(server, h);
      let browser: PerfResult["browser"];
      if (!opts.browser) browser = { skipped: "--no-browser" };
      else if (!portalBuilt())
        browser = { skipped: "portal not built (pnpm --filter @saakshi/web build)" };
      else {
        log("portal in a throttled browser");
        try {
          browser = await measurePortalInBrowser(server, h.busyCode, { cpuSlowdown: 4, runs: 3 });
        } catch (e) {
          browser = {
            skipped: `browser failed: ${e instanceof Error ? (e.message.split("\n")[0] ?? "") : String(e)}`,
          };
        }
      }
      log(`load: 50 entries/s for ${String(scale.loadSeconds)} s`);
      const load = await measureLoad(server, h, 50, scale.loadSeconds);
      log(
        `  p95 ${load.latencyMs.p95.toFixed(0)} ms, ${load.achievedPerSec.toFixed(1)}/s, peak ${load.peakRssMb.toFixed(0)} MB`,
      );
      return {
        scale: {
          members: scale.members,
          days: scale.days,
          entries: h.size,
          busyEntries: scale.busyEntries,
          fillSeconds: h.fillMs / 1000,
          sequencerBootMs,
          witnessBootMs,
          serverBootMs: server.bootMs,
          serverRssAfterBootMb: server.bootRssMb,
          dbRssMb: await db.rssMb(),
        },
        load,
        reads,
        browser,
        bundle: portalBundle(),
      };
    } finally {
      await server.stop();
      await db.stop();
    }
  } finally {
    rmSync(h.dir, { recursive: true, force: true });
  }
}
