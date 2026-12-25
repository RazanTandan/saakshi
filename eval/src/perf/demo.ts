/**
 * The deployment profile (step 9.5, ADR-0017): the public demo as Render runs it, a DEMO_MODE
 * co-hosted server in its own process, with its four databases in another process over the
 * Postgres protocol (the stand-in for Neon). Measured: the first boot of a fresh demo (migrations,
 * GENESIS and the 49-entry seed), CPU and memory while visitors add entries, and the boot after a
 * restart with that day's log.
 *
 * Render's free instance has 0.1 CPU. The projections divide measured CPU time by 0.1: a
 * CPU-bound estimate that ignores the round trips to Neon, so the real figure can only be slower.
 * They are labelled as projections wherever they are shown.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ed25519 } from "@noble/curves/ed25519.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { demoCards, personaKey } from "@saakshi/api/demo";
import { WITNESSES } from "@saakshi/api/local-network";
import { signEntry } from "@saakshi/shared";
import { DbServer, percentile, Server } from "./live.ts";

/** Render free web service: 0.1 CPU and 512 MB (render.com/docs/compute-plans, 2026-12-25). */
export const RENDER_FREE_CPU = 0.1;
export const RENDER_FREE_RAM_MB = 512;

export interface BootSample {
  entries: number;
  wallMs: number;
  /** CPU time used by the process until it listened (imports included). */
  cpuMs: number;
  rssMb: number;
}

export interface DemoProfile {
  freshBoot: BootSample;
  traffic: {
    entries: number;
    seconds: number;
    cpuMsPerEntry: number;
    p50LatencyMs: number;
    p95LatencyMs: number;
    peakRssMb: number;
  };
  restartBoot: BootSample;
  dbRssMb: number;
  /** Measured CPU ÷ 0.1: estimates for Render's free instance, CPU-bound, Neon latency excluded. */
  projection: {
    cpuShare: number;
    freshBootMs: number;
    restartBootMs: number;
    perEntryMs: number;
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64u = (b: Uint8Array) => base64urlnopad.encode(b);
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ulid = (ms: number, n: number): string => {
  let t = "";
  let v = ms;
  for (let i = 0; i < 10; i++) {
    t = (CROCKFORD[v % 32] ?? "0") + t;
    v = Math.floor(v / 32);
  }
  let r = "";
  let c = n;
  for (let i = 0; i < 16; i++) {
    r = (CROCKFORD[c % 32] ?? "0") + r;
    c = Math.floor(c / 32);
  }
  return t + r;
};

async function committedSize(base: string): Promise<number> {
  const res = await fetch(`${base}/v1/checkpoint`);
  const cp = (await res.json()) as { treeSize?: number };
  return cp.treeSize ?? 0;
}

async function boot(env: Record<string, string>): Promise<{ server: Server; sample: BootSample }> {
  const server = await Server.startEnv(env);
  const sample: BootSample = {
    entries: await committedSize(server.base),
    wallMs: server.bootMs,
    cpuMs: server.bootCpuMs,
    rssMb: server.bootRssMb,
  };
  return { server, sample };
}

export async function runDemoProfile(opts: {
  entries: number;
  ratePerSec: number;
  onProgress?: (line: string) => void;
}): Promise<DemoProfile> {
  const dir = mkdtempSync(join(tmpdir(), "saakshi-demo-profile-"));
  const dirs: Record<string, string> = { DATABASE_URL_COOP: join(dir, "coop") };
  for (const id of WITNESSES) dirs[`DATABASE_URL_W_${id.toUpperCase()}`] = join(dir, `w_${id}`);
  const db = await DbServer.startDirs(dirs);
  const seed = randomBytes(32);
  const env: Record<string, string> = {
    ...db.env,
    MODE: "cohosted",
    DEMO_MODE: "true",
    DEMO_SEED: b64u(seed),
    DEMO_RESET_TOKEN: b64u(randomBytes(32)),
    SECRETS_FILE: join(dir, "none.json"),
    SEQUENCER_SECRET_KEY: b64u(ed25519.utils.randomSecretKey()),
    PII_ENC_KEY: b64u(randomBytes(32)),
    PII_HMAC_KEY: b64u(randomBytes(32)),
    LOG_LEVEL: "silent",
    WEB_ROOT: "off",
    PORTAL_ROOT: "off",
    SECURE_COOKIES: "false",
    INTENT_LIMIT_PER_KEY: "100000",
  };
  for (const id of WITNESSES) {
    env[`WITNESS_SECRET_KEY_${id.toUpperCase()}`] = b64u(ed25519.utils.randomSecretKey());
  }

  try {
    const first = await boot(env);
    const freshBoot = first.sample;
    const server = first.server;
    opts.onProgress?.(`fresh demo boot: ${String(freshBoot.entries)} entries`);

    // Visitors: teller1 deposits to the first demo card at a steady rate.
    const config = (await (await fetch(`${server.base}/v1/config`)).json()) as { logId: string };
    const accountRef = demoCards(seed)[0]?.accountRef ?? "";
    const tellerKey = personaKey(seed, "teller1");
    const cpuBefore = await server.cpuMs();
    const latencies: number[] = [];
    let peakRss = await server.rssMb();
    const start = Date.now();
    const pending: Promise<void>[] = [];
    const sampler = setInterval(() => {
      void server.rssMb().then((r) => {
        peakRss = Math.max(peakRss, r);
      });
    }, 1000);
    // One poller for everyone (as a dashboard would), so polling does not inflate the CPU figure.
    const watch = { committed: await committedSize(server.base), on: true };
    const poller = (async () => {
      while (watch.on) {
        watch.committed = await committedSize(server.base);
        await sleep(50);
      }
    })();
    for (let i = 0; i < opts.entries; i++) {
      const due = start + (i * 1000) / opts.ratePerSec;
      if (due > Date.now()) await sleep(due - Date.now());
      const e = signEntry(
        0,
        {
          v: 1,
          logId: config.logId,
          intentId: ulid(Date.now(), i + 1),
          kind: "DEPOSIT",
          keyId: "k_teller1",
          signedAt: new Date().toISOString(),
          body: { accountRef, amountPaisa: "10000", channel: "COUNTER" },
        },
        tellerKey,
      );
      const sent = performance.now();
      pending.push(
        (async () => {
          const res = await fetch(`${server.base}/v1/intents`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ signed: e.signed, sig: e.sig }),
          });
          const reply = (await res.json()) as { seq?: number };
          if (res.status !== 202 || reply.seq === undefined) {
            throw new Error(`demo traffic refused: ${JSON.stringify(reply)}`);
          }
          const seq = reply.seq;
          while (watch.committed <= seq) await sleep(10);
          latencies.push(performance.now() - sent);
        })(),
      );
    }
    await Promise.all(pending);
    watch.on = false;
    await poller;
    clearInterval(sampler);
    const seconds = (Date.now() - start) / 1000;
    const cpuMsPerEntry = ((await server.cpuMs()) - cpuBefore) / opts.entries;
    peakRss = Math.max(peakRss, await server.rssMb());
    opts.onProgress?.(`demo traffic: ${String(opts.entries)} entries in ${seconds.toFixed(0)} s`);
    const dbRssMb = await db.rssMb();
    await server.stop();

    // A restart (Render restarts free services at any time): replay that day's log.
    const second = await boot(env);
    const restartBoot = second.sample;
    await second.server.stop();
    opts.onProgress?.(`demo restart: ${String(restartBoot.entries)} entries`);

    return {
      freshBoot,
      traffic: {
        entries: opts.entries,
        seconds,
        cpuMsPerEntry,
        p50LatencyMs: percentile(latencies, 50),
        p95LatencyMs: percentile(latencies, 95),
        peakRssMb: peakRss,
      },
      restartBoot,
      dbRssMb,
      projection: {
        cpuShare: RENDER_FREE_CPU,
        freshBootMs: freshBoot.cpuMs / RENDER_FREE_CPU,
        restartBootMs: restartBoot.cpuMs / RENDER_FREE_CPU,
        perEntryMs: cpuMsPerEntry / RENDER_FREE_CPU,
      },
    };
  } finally {
    await db.stop();
    rmSync(dir, { recursive: true, force: true });
  }
}
