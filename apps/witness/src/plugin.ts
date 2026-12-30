/**
 * HTTP API of one witness (Spec 03 §4, §8, §9). Mount standalone or under a prefix, e.g.
 * `app.register(witnessPlugin, { witness, prefix: "/w/regulator" })` for the co-hosted demo.
 */
import type { FastifyInstance, FastifyPluginAsync, FastifyReply } from "fastify";
import { b64, b64url, signedCheckpointToJson } from "@saakshi/tlog";
import { bearerMatches, DEFAULT_READ_LIMIT_PER_IP, ReadLimiter } from "./access.ts";
import { registerPortal } from "./portal.ts";
import type { Reply, Witness } from "./witness.ts";

export interface WitnessPluginOptions {
  witness: Witness;
  /**
   * Witness URLs as the member portal should reach them, by id. The co-hosted demo passes
   * relative paths (`/w/auditor`) so the portal works on whatever host and port it is served.
   * Defaults to the URLs in the network config.
   */
  publicUrls?: Readonly<Record<string, string>>;
  /** Folder of the built member portal (apps/web/dist-portal), served at `/portal/`. */
  portalRoot?: string;
  /**
   * Where browsers reach the sequencer ("" for this same origin, as co-hosted). Defaults to the
   * network config's `sequencerUrl`.
   */
  sequencerUrl?: string;
  /**
   * Who may read `/v1/summary`, `/v1/proposals` and `/v1/alerts`: "public" (co-hosted), a token to
   * send as `Authorization: Bearer`, or null for nobody (a standalone witness without a token).
   */
  operatorToken?: "public" | { token: string } | null;
  /** Reads per IP per minute (default 60). Raise only for tests and load tests on one machine. */
  readLimitPerIp?: number;
  clock?: () => number;
}

/**
 * Reads that are never limited. The sequencer polls `state` to catch a witness up and peers poll
 * `checkpoint` to detect a split view, so throttling either would weaken the protocol; both answer
 * from memory. The health checks are for the host and the uptime pinger.
 */
const UNLIMITED = new Set(["/v1/state", "/v1/checkpoint", "/v1/health/live", "/v1/health/ready"]);
const OPERATOR_ONLY = new Set(["/v1/summary", "/v1/proposals", "/v1/alerts"]);

const MAX_PAGE = 500;

function send(reply: FastifyReply, r: Reply): FastifyReply {
  return reply.code(r.status).send(r.body);
}

function int(value: unknown): number | null {
  if (typeof value !== "string" || !/^(0|[1-9][0-9]{0,15})$/.test(value)) return null;
  return Number(value);
}

/** bigint-safe JSON: amounts become decimal strings, Maps/Sets become plain JSON. */
function toJson(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return b64.encode(value);
  if (value instanceof Map)
    return Object.fromEntries([...value].map(([k, v]) => [String(k), toJson(v)]));
  if (value instanceof Set) return [...value].map(toJson);
  if (Array.isArray(value)) return value.map(toJson);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, toJson(v)]));
  }
  return value;
}

export const witnessPlugin: FastifyPluginAsync<WitnessPluginOptions> = async (
  app: FastifyInstance,
  {
    witness,
    publicUrls,
    portalRoot,
    sequencerUrl,
    operatorToken = "public",
    readLimitPerIp = DEFAULT_READ_LIMIT_PER_IP,
    clock = Date.now,
  },
) => {
  const urlOf = (w: { id: string; url: string }) => publicUrls?.[w.id] ?? w.url;
  const publicSequencerUrl = sequencerUrl ?? witness.network.sequencerUrl ?? null;

  // Reads are public and carry no credentials, so any origin may read them: a portal served
  // by one witness cross-checks the others (Spec 03 §10). A veto is authenticated by its own
  // signature and must reach every witness from the regulator's or auditor's page (Spec 03 §8).
  // Other writes stay same-origin.
  const vetoes = (url: string) => url.split("?")[0]?.endsWith("/v1/vetoes") === true;
  app.addHook("onSend", async (req, reply) => {
    if (req.method === "GET" || vetoes(req.url)) reply.header("access-control-allow-origin", "*");
  });

  const reads = new ReadLimiter(readLimitPerIp, clock);
  app.addHook("onRequest", async (req, reply) => {
    // The matched route, not the raw URL, so an encoded or odd path cannot slip past.
    const route = req.routeOptions.url?.slice(app.prefix.length);
    // Fastify answers HEAD on every GET route, doing the same work.
    if (req.method !== "GET" && req.method !== "HEAD") return;
    if (route?.startsWith("/v1/") !== true) return;
    const operator =
      typeof operatorToken === "object" &&
      operatorToken !== null &&
      bearerMatches(req.headers.authorization, operatorToken.token);
    // An operator's open dashboard polls all day; wrong tokens count against the limit.
    if (operator || UNLIMITED.has(route)) return;
    const wait = reads.hit(req.ip);
    if (wait !== null) {
      return reply
        .code(429)
        .header("retry-after", String(wait))
        .header("access-control-expose-headers", "retry-after")
        .send({ error: "rate-limited" });
    }
    if (operatorToken !== "public" && OPERATOR_ONLY.has(route)) {
      return reply
        .code(401)
        .header("www-authenticate", "Bearer")
        .send({ error: "operator-token-required" });
    }
  });
  if (portalRoot !== undefined) {
    await registerPortal(app, portalRoot, witness.network.witnesses.map(urlOf), publicSequencerUrl);
  }

  // --- writes -------------------------------------------------------------
  app.post("/v1/checkpoints", async (req, reply) => send(reply, await witness.submit(req.body)));
  app.post("/v1/vetoes", async (req, reply) => send(reply, await witness.submitVeto(req.body)));
  app.options("/v1/vetoes", async (_req, reply) =>
    reply
      .header("access-control-allow-methods", "POST")
      .header("access-control-allow-headers", "content-type")
      .header("access-control-max-age", "600")
      .code(204)
      .send(),
  );
  app.post("/v1/committed", async (req, reply) =>
    send(reply, await witness.receiveCommitted(req.body)),
  );

  // --- liveness (no DB: the uptime pinger must not wake the database) ------
  app.get("/v1/health/live", async () => ({ ok: true, witnessId: witness.id }));
  app.get("/v1/health/ready", async (_req, reply) => {
    try {
      await witness.store.ping();
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  // --- reads --------------------------------------------------------------
  app.get("/v1/state", async () => witness.getState());

  /** What the member portal pins: the keys and URLs this witness itself runs with. */
  app.get("/v1/network", async () => {
    const n = witness.network;
    return {
      logId: n.logId,
      sequencerPublicKey: n.sequencerPublicKey,
      quorum: n.quorum,
      witnesses: n.witnesses.map((w) => ({
        id: w.id,
        publicKey: w.publicKey,
        url: urlOf(w),
      })),
      self: witness.id,
      operatorTokenRequired: operatorToken !== "public",
      sequencerUrl: publicSequencerUrl,
      proposalTtlSec: witness.rules.policy?.proposalTtlSec ?? null,
    };
  });

  /** A key as this witness's replay holds it: how the oversight app checks a key file. */
  app.get("/v1/keys/:keyId", async (req, reply) => {
    const { keyId } = req.params as { keyId: string };
    const key = witness.rules.registry.get(keyId);
    if (key === undefined) return reply.code(404).send({ error: "unknown-key" });
    return {
      keyId,
      publicKey: b64url.encode(key.publicKey),
      role: key.role,
      personId: key.personId,
      orgId: key.orgId,
      ...(key.branchId === undefined ? {} : { branchId: key.branchId }),
      status: key.status,
      addedSeq: key.addedSeq,
    };
  });

  app.get("/v1/checkpoint", async (_req, reply) => {
    const latest = witness.latestCheckpoint();
    if (latest === null) return reply.code(404).send({ error: "no-checkpoint" });
    return { ...latest.json, committed: latest.committed };
  });

  app.get("/v1/entries", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const from = int(q["from"] ?? "0");
    const limit = int(q["limit"] ?? "100");
    if (from === null || limit === null || limit < 1 || limit > MAX_PAGE) {
      return reply.code(400).send({ error: "bad-request" });
    }
    const rows = await witness.store.getEntries(from, limit);
    return { entries: rows.map((r) => JSON.parse(r.entryJcs) as unknown) };
  });

  app.get("/v1/proofs/inclusion", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const seq = int(q["seq"]);
    const size = int(q["size"]);
    const proof = seq === null || size === null ? null : witness.inclusionProof(seq, size);
    if (proof === null) return reply.code(400).send({ error: "bad-request" });
    return { seq, size, proof: proof.map((h) => b64.encode(h)) };
  });

  app.get("/v1/proofs/consistency", async (req, reply) => {
    const q = req.query as Record<string, unknown>;
    const first = int(q["first"]);
    const second = int(q["second"]);
    const proof =
      first === null || second === null ? null : witness.consistencyProof(first, second);
    if (proof === null) return reply.code(400).send({ error: "bad-request" });
    return { first, second, proof: proof.map((h) => b64.encode(h)) };
  });

  app.get("/v1/accounts/:accountRef", async (req, reply) => {
    const { accountRef } = req.params as { accountRef: string };
    if (!/^[A-Za-z0-9_-]{43}$/.test(accountRef))
      return reply.code(400).send({ error: "bad-request" });
    const checkpoint = witness.latestCommitted();
    if (checkpoint === null) return reply.code(404).send({ error: "no-committed-checkpoint" });
    const size = checkpoint.treeSize;
    const seqs = (await witness.store.accountSeqs(accountRef)).filter((s) => s < size);
    const rows = await witness.store.getEntriesBySeqs(seqs);
    const entries = rows.map((r) => JSON.parse(r.entryJcs) as { signed: { body: unknown } });
    // Include each referenced PROPOSE entry so the browser can see what was approved/executed.
    const referenced = new Set<number>();
    for (const e of entries) {
      const p = (e.signed.body as { proposalSeq?: unknown }).proposalSeq;
      if (typeof p === "number" && p < size && !seqs.includes(p)) referenced.add(p);
    }
    const extra = await witness.store.getEntriesBySeqs([...referenced]);
    const all = [...rows, ...extra].sort((a, b) => a.seq - b.seq);
    return {
      accountRef,
      checkpoint: signedCheckpointToJson(checkpoint),
      entries: all.map((r) => ({
        entry: JSON.parse(r.entryJcs) as unknown,
        proof: (witness.inclusionProof(r.seq, size) ?? []).map((h) => b64.encode(h)),
      })),
    };
  });

  app.get("/v1/proposals", async (req) => {
    const q = req.query as Record<string, unknown>;
    const status = typeof q["status"] === "string" ? q["status"] : undefined;
    const flag = typeof q["flag"] === "string" ? q["flag"] : undefined;
    const proposals = [...witness.rules.proposals.values()].filter(
      (p) =>
        (status === undefined || p.status === status) &&
        (flag === undefined || (p.flags as string[]).includes(flag)),
    );
    return { proposals: toJson(proposals) };
  });

  app.get("/v1/summary", async () => {
    const s = witness.rules;
    let deposits = 0n;
    for (const a of s.accounts.values()) deposits += a.balance;
    let outstanding = 0n;
    for (const l of s.loans.values()) outstanding += l.outstanding;
    const open = [...s.proposals.values()].filter((p) => p.status === "OPEN");
    return toJson({
      size: witness.size,
      accounts: s.accounts.size,
      totalBalancesPaisa: deposits,
      loansOutstandingPaisa: outstanding,
      openProposals: open.length,
      flaggedOpenProposals: open.filter((p) => p.flags.length > 0).length,
      cashVariances: s.cashVariances.filter((v) => v.expected !== v.counted),
      alerts: await witness.store.countAlerts(),
    });
  });

  app.get("/v1/alerts", async () => ({ alerts: await witness.store.listAlerts(200) }));
};
