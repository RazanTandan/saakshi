/**
 * Measurements against the real co-hosted server in its own process, over HTTP, as a client
 * would see it: boot time, memory, submit-to-committed latency under a steady load, sustained
 * throughput, and read times for the staff account view, the witness account route and the
 * portal's verification.
 */
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { signEntry, type EntryKind, type JsonValue } from "@saakshi/shared";
import { verifyAccount, type PortalConfig } from "@saakshi/web/portal-verify";
import type { History } from "./history.ts";

const SERVER = fileURLToPath(new URL("./server.ts", import.meta.url));
const DB_SERVER = fileURLToPath(new URL("./db-server.ts", import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MB = 1024 * 1024;

export function percentile(values: readonly number[], p: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i] ?? Number.NaN;
}

/** A child process that reports "ready" over IPC, answers "rss" and stops on "stop". */
class Child {
  private readonly child: ChildProcess;
  readonly ready: Record<string, unknown>;

  private constructor(child: ChildProcess, ready: Record<string, unknown>) {
    this.child = child;
    this.ready = ready;
  }

  static fork(script: string, arg: unknown, timeoutMs: number): Promise<Child> {
    const child = fork(script, [JSON.stringify(arg)], {
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    let stderr = "";
    child.stderr?.on("data", (d: Buffer) => (stderr += d.toString()));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error(`${script} did not start in time`));
      }, timeoutMs);
      child.on("message", (m: Record<string, unknown>) => {
        if (m["type"] !== "ready") return;
        clearTimeout(timer);
        child.removeAllListeners("exit");
        resolve(new Child(child, m));
      });
      child.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`${script} exited (${String(code)}): ${stderr.slice(-2000)}`));
      });
    });
  }

  /** Sends `{type}` and resolves with the child's answer of the same type. */
  ask(type: string): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      const on = (m: Record<string, unknown>) => {
        if (m["type"] !== type) return;
        this.child.off("message", on);
        resolve(m);
      };
      this.child.on("message", on);
      this.child.send({ type });
    });
  }

  async rssMb(): Promise<number> {
    return Number((await this.ask("rss"))["rss"] ?? 0) / MB;
  }

  stop(): Promise<void> {
    return new Promise((resolve) => {
      const t = setTimeout(() => {
        this.child.kill();
        resolve();
      }, 30_000);
      this.child.once("exit", () => {
        clearTimeout(t);
        resolve();
      });
      this.child.send({ type: "stop" });
    });
  }
}

/**
 * The four databases in a process of their own, served over the Postgres protocol: the stand-in
 * for the deployment's external Postgres.
 */
export class DbServer {
  private readonly child: Child;
  readonly env: Record<string, string>;

  private constructor(child: Child, env: Record<string, string>) {
    this.child = child;
    this.env = env;
  }

  static async start(h: History): Promise<DbServer> {
    const dirs: Record<string, string> = {};
    for (const [k, v] of Object.entries(h.env))
      if (k.startsWith("DATABASE_URL_")) dirs[k] = v.replace(/^pglite:/, "");
    return DbServer.startDirs(dirs);
  }

  /** Serves each PGlite directory, keyed by the env var that will name its URL. */
  static async startDirs(dirs: Record<string, string>): Promise<DbServer> {
    const child = await Child.fork(DB_SERVER, dirs, 600_000);
    const ports = child.ready["ports"] as Record<string, number>;
    const env: Record<string, string> = {};
    for (const [k, port] of Object.entries(ports))
      env[k] = `postgres://postgres:postgres@127.0.0.1:${String(port)}/postgres`;
    return new DbServer(child, env);
  }

  rssMb(): Promise<number> {
    return this.child.rssMb();
  }

  stop(): Promise<void> {
    return this.child.stop();
  }
}

export class Server {
  readonly base: string;
  readonly bootMs: number;
  readonly bootRssMb: number;
  /** CPU time (user + system) the process had used when it was listening, imports included. */
  readonly bootCpuMs: number;
  private readonly child: Child;

  private constructor(child: Child) {
    this.child = child;
    this.base = `http://127.0.0.1:${String(child.ready["port"])}`;
    this.bootMs = Number(child.ready["bootMs"]);
    this.bootRssMb = Number(child.ready["rss"]) / MB;
    this.bootCpuMs = Number(child.ready["cpuMs"]);
  }

  /** Starts the server child with exactly this environment. */
  static async startEnv(env: Record<string, string>, timeoutMs = 600_000): Promise<Server> {
    return new Server(await Child.fork(SERVER, env, timeoutMs));
  }

  /** CPU time the server process has used so far, in ms. */
  async cpuMs(): Promise<number> {
    return Number((await this.child.ask("cpu"))["cpuMs"]);
  }

  /** Starts the co-hosted server on the history's databases (or `dbEnv`'s); resolves when it listens. */
  static async start(
    h: History,
    dbEnv: Record<string, string> = {},
    timeoutMs = 3_600_000,
  ): Promise<Server> {
    const env = {
      ...h.env,
      ...dbEnv,
      LOG_LEVEL: "silent",
      SECURE_COOKIES: "false",
      LOGIN_LIMIT_PER_IP: "100000",
      WITNESS_READ_LIMIT_PER_IP: "10000000",
      INTENT_LIMIT_PER_KEY: "10000000",
      WEB_ROOT: "off",
    };
    return new Server(await Child.fork(SERVER, env, timeoutMs));
  }

  /** Resident set size of the server process, in MB. */
  rssMb(): Promise<number> {
    return this.child.rssMb();
  }

  stop(): Promise<void> {
    return this.child.stop();
  }
}

async function getJson(
  url: string,
  headers: Record<string, string> = {},
): Promise<{ json: unknown; bytes: number }> {
  const res = await fetch(url, { headers });
  const text = await res.text();
  if (!res.ok) throw new Error(`GET ${url}: HTTP ${String(res.status)} ${text.slice(0, 200)}`);
  return { json: JSON.parse(text) as unknown, bytes: Buffer.byteLength(text) };
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
let loadIntent = 0;
function ulid(ms: number): string {
  let t = "";
  let v = ms;
  for (let i = 0; i < 10; i++) {
    t = (CROCKFORD[v % 32] ?? "0") + t;
    v = Math.floor(v / 32);
  }
  let r = "";
  let c = ++loadIntent + 0x7fff_0000;
  for (let i = 0; i < 16; i++) {
    r = (CROCKFORD[c % 32] ?? "0") + r;
    c = Math.floor(c / 32);
  }
  return t + r;
}

function signedIntent(h: History, person: string, kind: EntryKind, body: unknown): unknown {
  const k = h.keys[person];
  if (k === undefined) throw new Error(`no key for ${person}`);
  const now = Date.now();
  const e = signEntry(
    0,
    {
      v: 1,
      logId: h.logId,
      intentId: ulid(now),
      kind,
      keyId: k.keyId,
      signedAt: new Date(now).toISOString(),
      body: body as JsonValue,
    },
    k.secretKey,
  );
  return { signed: e.signed, sig: e.sig };
}

export interface LoadResult {
  offeredPerSec: number;
  seconds: number;
  submitted: number;
  rejected: number;
  committed: number;
  /** Entries committed while sending, per second of sending. */
  achievedPerSec: number;
  /** Entries submitted but not committed when sending stopped. */
  backlogAtEnd: number;
  /** The most entries ever waiting to commit during the run (bounded = keeping up). */
  maxBacklog: number;
  latencyMs: { p50: number; p95: number; max: number };
  peakRssMb: number;
}

/**
 * Deposits from one teller at a fixed rate; latency is from just before the POST to the first
 * poll of the public `/v1/checkpoint` (every 25 ms) whose committed size covers the entry.
 */
export async function measureLoad(
  server: Server,
  h: History,
  ratePerSec: number,
  seconds: number,
): Promise<LoadResult> {
  const sentAt = new Map<number, number>();
  const committedAt = new Map<number, number>();
  let rejected = 0;
  const run = { sending: true };
  let peakRss = await server.rssMb();
  let maxBacklog = 0;
  const total = Math.round(ratePerSec * seconds);

  const poller = (async () => {
    let waitingFrom = 0;
    for (;;) {
      const { json } = await getJson(`${server.base}/v1/checkpoint`);
      const size = (json as { treeSize: number }).treeSize;
      const now = performance.now();
      for (const [seq] of sentAt)
        if (seq < size && !committedAt.has(seq)) committedAt.set(seq, now);
      if (run.sending) maxBacklog = Math.max(maxBacklog, sentAt.size - committedAt.size);
      if (!run.sending) {
        waitingFrom ||= now;
        if (committedAt.size >= sentAt.size || now - waitingFrom > 60_000) return;
      }
      await sleep(25);
    }
  })();
  const rssSampler = (async () => {
    while (run.sending) {
      peakRss = Math.max(peakRss, await server.rssMb());
      await sleep(1000);
    }
  })();

  const t0 = performance.now();
  const inflight: Promise<void>[] = [];
  for (let i = 0; i < total; i++) {
    const due = t0 + (i * 1000) / ratePerSec;
    const wait = due - performance.now();
    if (wait > 0) await sleep(wait);
    const ref = h.memberRefs[i % h.memberRefs.length] ?? h.busyRef;
    const body = signedIntent(h, "teller1", "DEPOSIT", {
      accountRef: ref,
      amountPaisa: "10000",
      channel: "COUNTER",
    });
    const start = performance.now();
    inflight.push(
      fetch(`${server.base}/v1/intents`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })
        .then(async (res) => {
          const reply = (await res.json()) as { seq?: number };
          if (res.status === 202 && typeof reply.seq === "number") sentAt.set(reply.seq, start);
          else rejected++;
        })
        .catch(() => {
          rejected++;
        }),
    );
  }
  await Promise.all(inflight);
  const sendEnd = performance.now();
  const backlogAtEnd = sentAt.size - committedAt.size;
  run.sending = false;
  await Promise.all([poller, rssSampler]);
  const lat: number[] = [];
  let whileSending = 0;
  for (const [seq, s] of sentAt) {
    const c = committedAt.get(seq);
    if (c !== undefined) {
      lat.push(c - s);
      if (c <= sendEnd) whileSending++;
    }
  }
  return {
    offeredPerSec: ratePerSec,
    seconds,
    submitted: sentAt.size + rejected,
    rejected,
    committed: committedAt.size,
    achievedPerSec: whileSending / ((sendEnd - t0) / 1000),
    backlogAtEnd,
    maxBacklog,
    latencyMs: { p50: percentile(lat, 50), p95: percentile(lat, 95), max: Math.max(...lat) },
    peakRssMb: peakRss,
  };
}

export interface ReadResult {
  staffAccountViewMs: { p50: number; p95: number };
  witnessAccountMs: { p50: number; p95: number };
  busyAccount: {
    entries: number;
    replyBytes: number;
    replyGzipBytes: number;
    proofHashesMax: number;
    routeMs: number;
  };
  consistencyProof: { first: number; second: number; hashes: number; bytes: number };
  portalNodeVerifyMs: { typical: number; busy: number };
  treeSize: number;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const t = performance.now();
  const value = await fn();
  return { ms: performance.now() - t, value };
}

/** Read paths at the history's scale, `samples` random members each. */
export async function measureReads(server: Server, h: History, samples = 50): Promise<ReadResult> {
  const login = h.staff.find((s) => s.username === "manager1");
  if (login === undefined) throw new Error("no manager1 login");
  const res = await fetch(`${server.base}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: login.username, password: login.password }),
  });
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  if (!res.ok) throw new Error(`login: HTTP ${String(res.status)}`);
  const pick = (i: number) => h.memberRefs[(i * 7919) % h.memberRefs.length] ?? h.busyRef;

  const staff: number[] = [];
  const witness: number[] = [];
  for (let i = 0; i < samples; i++) {
    staff.push(
      (await timed(() => getJson(`${server.base}/v1/accounts/${pick(i)}`, { cookie }))).ms,
    );
    witness.push(
      (await timed(() => getJson(`${server.base}/w/regulator/v1/accounts/${pick(i)}`))).ms,
    );
  }
  const busy = await timed(() => getJson(`${server.base}/w/regulator/v1/accounts/${h.busyRef}`));
  const reply = busy.value.json as {
    entries: { proof: string[] }[];
    checkpoint: { treeSize: number };
  };
  const text = JSON.stringify(reply);
  const size = reply.checkpoint.treeSize;
  const first = Math.max(1, Math.floor(size * 0.99));
  const cons = await getJson(
    `${server.base}/v1/proofs/consistency?first=${String(first)}&second=${String(size)}`,
  );
  const consHashes = (cons.json as { proof: string[] }).proof.length;

  const config = (await getJson(`${server.base}/w/regulator/v1/network`)).json as PortalConfig;
  const fetchJson = async (url: string) => (await getJson(url)).json;
  const pageBase = `${server.base}/w/regulator/portal/`;
  const verify = async (ref: string) => {
    const r = await timed(() => verifyAccount(config, ref, fetchJson, pageBase));
    if (r.value.verdict !== "verified")
      throw new Error(
        `portal verification: ${r.value.verdict} ${JSON.stringify(r.value.problems)}`,
      );
    return r.ms;
  };
  const typical: number[] = [];
  const heavy: number[] = [];
  for (let i = 0; i < 5; i++) {
    typical.push(await verify(pick(i)));
    heavy.push(await verify(h.busyRef));
  }
  return {
    staffAccountViewMs: { p50: percentile(staff, 50), p95: percentile(staff, 95) },
    witnessAccountMs: { p50: percentile(witness, 50), p95: percentile(witness, 95) },
    busyAccount: {
      entries: reply.entries.length,
      replyBytes: Buffer.byteLength(text),
      replyGzipBytes: gzipSync(text).length,
      proofHashesMax: Math.max(...reply.entries.map((e) => e.proof.length)),
      routeMs: busy.ms,
    },
    consistencyProof: { first, second: size, hashes: consHashes, bytes: consHashes * 32 },
    portalNodeVerifyMs: { typical: percentile(typical, 50), busy: percentile(heavy, 50) },
    treeSize: size,
  };
}
