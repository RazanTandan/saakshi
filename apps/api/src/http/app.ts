/**
 * The sequencer's HTTP API (Spec 05). Coop staff (TELLER, MANAGER, BOARD) use a session;
 * POST /v1/intents is authenticated by the entry signature alone (ADR-0006), so regulator,
 * auditor and governor staff can submit from their own witness's origin.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, randomBytes } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
  type FastifyServerOptions,
} from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { z } from "zod";
import type { NetworkConfig } from "@saakshi/config";
import { DUMMY_HASH, verifyPassword } from "../auth/password.ts";
import type { Sequencer } from "../sequencer.ts";
import type { StaffRole, StaffRow, StaffStore } from "../staff-store.ts";
import type { MembersStore } from "../members-store.ts";
import { checkPiiKeys, type PiiKeys } from "../pii.ts";
import { toJson } from "./json.ts";
import { registerDemoRoutes, type DemoOptions } from "./demo.ts";
import { registerLedgerRoutes } from "./ledger.ts";
import { registerMemberRoutes } from "./members.ts";
import { openApiDocument } from "./openapi.ts";
import { problem } from "./problem.ts";
import { zLogin, zStaffKey } from "./schemas.ts";
import { RateLimiter } from "./rate-limit.ts";
import { registerWebApp, type WebApp } from "./web.ts";

export const SESSION_COOKIE = "saakshi_sid";
const EIGHT_HOURS = 8 * 3600_000;

export interface ApiOptions {
  sequencer: Sequencer;
  staff: StaffStore;
  network: NetworkConfig;
  clock?: () => number;
  /** Secure cookies (HTTPS). Off only for local HTTP development. */
  secureCookies?: boolean;
  sessionIdleMs?: number;
  /** Origins allowed to call POST /v1/intents cross-origin (the witnesses' web apps). */
  corsOrigins?: string[];
  logger?: FastifyServerOptions["logger"];
  heartbeatMs?: number;
  /** Login attempts per IP per minute (default 5). Raise only for tests on one machine. */
  loginLimitPerIp?: number;
  /** Intents per signing key per minute (default 120); the per-IP limit is at least this. */
  intentLimitPerKey?: number;
  /** Directory of the built web app (apps/web/dist) to serve at `/`; omitted, no app is served. */
  webRoot?: string;
  /** Member onboarding (PII). Both or neither. */
  members?: MembersStore;
  pii?: PiiKeys;
  /** The public demo (DEMO_MODE): persona sign-in and the token-protected reset (ADR-0017). */
  demo?: DemoOptions;
}

export interface AuthedStaff {
  staff: StaffRow;
  sessionId: string;
  csrfToken: string;
}

declare module "fastify" {
  interface FastifyRequest {
    auth: AuthedStaff | null;
  }
  interface FastifyInstance {
    /** Every route registered, for the OpenAPI coverage test. */
    routeList: { method: string; url: string }[];
  }
}

function tokenHash(token: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(token)));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function readCookie(req: FastifyRequest, name: string): string | null {
  const header = req.headers.cookie;
  if (header === undefined) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** Log redaction for pino: never log secrets or PII (Spec 04 §3). */
export const LOG_REDACT = {
  paths: [
    "req.headers.cookie",
    "req.headers.authorization",
    'req.headers["x-csrf-token"]',
    'res.headers["set-cookie"]',
  ],
  censor: "[redacted]",
};

export async function buildApi(opts: ApiOptions): Promise<FastifyInstance> {
  const clock = opts.clock ?? Date.now;
  const idleMs = opts.sessionIdleMs ?? EIGHT_HOURS;
  const secure = opts.secureCookies ?? true;
  const corsOrigins = new Set(opts.corsOrigins ?? []);
  const seq = opts.sequencer;

  const loginByIp = new RateLimiter(opts.loginLimitPerIp ?? 5, 60_000, clock);
  const loginByUser = new RateLimiter(20, 3600_000, clock);
  const perSession = new RateLimiter(120, 60_000, clock);
  const intentsByKey = new RateLimiter(opts.intentLimitPerKey ?? 120, 60_000, clock);
  const intentsByIp = new RateLimiter(Math.max(300, opts.intentLimitPerKey ?? 0), 60_000, clock);

  /** Counts a hit on every limiter; on the first refusal sends 429 with Retry-After (RFC 9110). */
  function limited(reply: FastifyReply, checks: [RateLimiter, string][]): FastifyReply | null {
    for (const [limiter, key] of checks) {
      if (!limiter.hit(key)) {
        void reply.header("retry-after", String(limiter.retryAfterSec(key)));
        return problem(reply, 429, "rate-limited");
      }
    }
    return null;
  }

  const app = Fastify({
    logger: opts.logger === undefined || opts.logger === false ? false : opts.logger,
    bodyLimit: 1024 * 1024,
    trustProxy: true,
  });
  app.decorateRequest("auth", null);
  const routeList: { method: string; url: string }[] = [];
  app.decorate("routeList", routeList);
  app.addHook("onRoute", (r) => {
    for (const m of Array.isArray(r.method) ? r.method : [r.method]) {
      routeList.push({ method: String(m), url: r.url });
    }
  });

  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-content-type-options", "nosniff");
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "no-referrer");
    if (!reply.hasHeader("content-security-policy")) {
      reply.header("content-security-policy", "default-src 'none'; frame-ancestors 'none'");
    }
  });

  app.setErrorHandler(async (err: { statusCode?: number; message: string }, req, reply) => {
    const status = err.statusCode !== undefined && err.statusCode < 500 ? err.statusCode : 500;
    if (status === 500) req.log.error({ err }, "unhandled error");
    return problem(
      reply,
      status,
      status === 500 ? "internal" : "validation",
      status === 500 ? undefined : err.message,
    );
  });
  let web: WebApp | null = null;
  app.setNotFoundHandler(async (req, reply) => {
    if (web?.fallback(req, reply) === true) return reply;
    return problem(reply, 404, "not-found");
  });

  function setSessionCookie(reply: FastifyReply, token: string, maxAgeSec: number): void {
    const attrs = [
      `${SESSION_COOKIE}=${token}`,
      "Path=/",
      "HttpOnly",
      "SameSite=Strict",
      `Max-Age=${String(maxAgeSec)}`,
    ];
    if (secure) attrs.push("Secure");
    reply.header("set-cookie", attrs.join("; "));
  }

  /** Resolves the session cookie. Extends the idle timeout; never throws. */
  async function authenticate(req: FastifyRequest): Promise<AuthedStaff | null> {
    const token = readCookie(req, SESSION_COOKIE);
    if (token === null || token.length > 100) return null;
    const id = tokenHash(token);
    const session = await opts.staff.getSession(id);
    const now = clock();
    if (session === null) return null;
    if (session.expiresAt.getTime() <= now) {
      await opts.staff.deleteSession(id);
      return null;
    }
    const staff = await opts.staff.getStaff(session.staffId);
    if (staff?.status !== "ACTIVE") return null;
    // Extend at most once a minute, so reads do not each write.
    if (session.expiresAt.getTime() - now < idleMs - 60_000) {
      await opts.staff.touchSession(id, new Date(now + idleMs));
    }
    return { staff, sessionId: id, csrfToken: session.csrfToken };
  }

  /** preHandler factory: requires a session (and role), the CSRF token on writes, and rate-limits. */
  function requireStaff(roles?: StaffRole[]) {
    return async (req: FastifyRequest, reply: FastifyReply) => {
      const auth = await authenticate(req);
      if (auth === null) return problem(reply, 401, "unauthenticated");
      const over = limited(reply, [[perSession, auth.sessionId]]);
      if (over !== null) return over;
      if (req.method !== "GET" && req.method !== "HEAD") {
        const header = req.headers["x-csrf-token"];
        if (typeof header !== "string" || !constantTimeEqual(header, auth.csrfToken)) {
          return problem(reply, 403, "csrf");
        }
      }
      if (roles !== undefined && !roles.includes(auth.staff.role))
        return problem(reply, 403, "forbidden");
      req.auth = auth;
      return undefined;
    };
  }

  /** Identity comes from the session; the key from the on-log registry (03_ARCHITECTURE §12). */
  function staffView(s: StaffRow): Record<string, unknown> {
    const keyId = seq.state.activeKeyByPerson.get(s.personId) ?? null;
    // An enrolled key that reached the log (and was later revoked) is no longer pending.
    const pending = s.pendingPublicKey !== null && !onLogKey(s.pendingPublicKey);
    const keyStatus = keyId !== null ? "ACTIVE" : pending ? "PENDING" : "NONE";
    const onLog = keyId === null ? undefined : seq.state.registry.get(keyId);
    return {
      id: s.id,
      personId: s.personId,
      displayName: s.displayName,
      role: s.role,
      orgId: s.orgId,
      branchId: s.branchId,
      keyId,
      keyStatus,
      // The browser checks its stored key against this before signing anything.
      publicKey:
        onLog !== undefined
          ? base64urlnopad.encode(onLog.publicKey)
          : pending
            ? s.pendingPublicKey
            : null,
    };
  }

  function onLogKey(publicKey: string): boolean {
    for (const k of seq.state.registry.values()) {
      if (base64urlnopad.encode(k.publicKey) === publicKey) return true;
    }
    return false;
  }

  // --- auth -----------------------------------------------------------------

  /** A new session for a staff member who has proved who they are; sets the cookie. */
  async function startSession(req: FastifyRequest, reply: FastifyReply, staff: StaffRow) {
    const token = base64urlnopad.encode(randomBytes(32));
    const csrfToken = base64urlnopad.encode(randomBytes(32));
    const now = clock();
    await opts.staff.deleteExpiredSessions(new Date(now));
    await opts.staff.createSession({
      id: tokenHash(token),
      staffId: staff.id,
      csrfToken,
      expiresAt: new Date(now + idleMs),
      ip: req.ip,
      userAgent: req.headers["user-agent"]?.slice(0, 200) ?? null,
    });
    setSessionCookie(reply, token, Math.floor(idleMs / 1000));
    return { staff: staffView(staff), csrfToken };
  }

  app.post("/v1/auth/login", async (req, reply) => {
    const parsed = zLogin.safeParse(req.body);
    if (!parsed.success) return problem(reply, 400, "validation", z.prettifyError(parsed.error));
    const { username, password } = parsed.data;
    const over = limited(reply, [
      [loginByIp, req.ip],
      [loginByUser, username.toLowerCase()],
    ]);
    if (over !== null) return over;
    const staff = await opts.staff.findByUsername(username);
    // Always run argon2, so response time does not reveal whether the username exists.
    const ok = verifyPassword(password, staff?.passwordHash ?? DUMMY_HASH);
    if (staff === null || !ok || staff.status !== "ACTIVE") {
      return problem(reply, 401, "unauthenticated", "Wrong username or password");
    }
    return startSession(req, reply, staff);
  });

  app.post("/v1/auth/logout", { preHandler: requireStaff() }, async (req, reply) => {
    if (req.auth !== null) await opts.staff.deleteSession(req.auth.sessionId);
    setSessionCookie(reply, "", 0);
    return reply.code(204).send();
  });

  // Same shape as the login reply, so a reloaded page gets its CSRF token back. Same-origin
  // only (no CORS here), so another site cannot read it.
  app.get("/v1/auth/me", { preHandler: requireStaff() }, async (req) =>
    req.auth === null ? null : { staff: staffView(req.auth.staff), csrfToken: req.auth.csrfToken },
  );

  // --- config ---------------------------------------------------------------

  app.get("/v1/config", async () => ({
    logId: opts.network.logId,
    quorum: opts.network.quorum,
    witnesses: opts.network.witnesses,
    sequencerPublicKey: opts.network.sequencerPublicKey,
    policy: toJson(seq.state.policy),
    demoMode: opts.demo !== undefined,
  }));

  registerDemoRoutes(app, {
    demo: opts.demo,
    sequencer: seq,
    staff: opts.staff,
    limiter: new RateLimiter(30, 60_000, clock),
    limited,
    startSession,
  });

  // --- staff keys -----------------------------------------------------------

  /** Coop staff and key status: for GOV_ADD/REVOKE_KEY (MANAGER) and related parties (BOARD). */
  app.get("/v1/staff", { preHandler: requireStaff(["MANAGER", "BOARD"]) }, async () => ({
    items: (await opts.staff.listStaff())
      .filter((s) => s.status === "ACTIVE")
      .map((s) => ({ ...staffView(s), username: s.username })),
  }));

  app.post("/v1/staff/me/key", { preHandler: requireStaff() }, async (req, reply) => {
    const auth = req.auth;
    if (auth === null) return problem(reply, 401, "unauthenticated");
    const parsed = zStaffKey.safeParse(req.body);
    if (!parsed.success) return problem(reply, 400, "validation", z.prettifyError(parsed.error));
    if (seq.state.activeKeyByPerson.has(auth.staff.personId)) {
      return problem(reply, 409, "conflict", "You already have an active key; ask for a rotation");
    }
    await opts.staff.setPendingKey(auth.staff.id, parsed.data.publicKey);
    return reply.code(202).send({ keyStatus: "PENDING" });
  });

  // --- ledger writes (signature-authenticated) ------------------------------

  function cors(req: FastifyRequest, reply: FastifyReply): void {
    const origin = req.headers.origin;
    if (origin !== undefined && corsOrigins.has(origin)) {
      reply.header("access-control-allow-origin", origin);
      reply.header("vary", "origin");
    }
  }

  app.options("/v1/intents", async (req, reply) => {
    cors(req, reply);
    reply.header("access-control-allow-methods", "POST");
    reply.header("access-control-allow-headers", "content-type");
    reply.header("access-control-max-age", "600");
    return reply.code(204).send();
  });

  app.post("/v1/intents", async (req, reply) => {
    cors(req, reply);
    const signed = (req.body as { signed?: { keyId?: unknown } } | null)?.signed;
    const keyId = typeof signed?.keyId === "string" ? signed.keyId : "?";
    const over = limited(reply, [
      [intentsByIp, req.ip],
      [intentsByKey, keyId],
    ]);
    if (over !== null) return over;
    const dryRun = (req.query as Record<string, unknown>)["dryRun"] === "true";
    const r = await seq.submit(req.body, { dryRun });
    if (r.status === 202 || r.status === 200) {
      const body =
        r.status === 202 && seq.quorumUnavailable
          ? { ...r.body, warning: "witness-quorum-unavailable" }
          : r.body;
      return reply.code(r.status).send(body);
    }
    const code = typeof r.body["code"] === "string" ? r.body["code"] : "validation";
    const detail = typeof r.body["detail"] === "string" ? r.body["detail"] : undefined;
    const extra = typeof r.body["intentId"] === "string" ? { intentId: r.body["intentId"] } : {};
    return problem(reply, r.status, code, detail, extra);
  });

  /** Public: entries carry no PII and the witnesses publish them anyway. */
  app.get("/v1/intents/:intentId", async (req, reply) => {
    cors(req, reply);
    const { intentId } = req.params as { intentId: string };
    const found = await seq.lookupIntent(intentId);
    return found ?? problem(reply, 404, "not-found");
  });

  registerLedgerRoutes(app, {
    requireStaff,
    sequencer: seq,
    clock,
    ...(opts.heartbeatMs === undefined ? {} : { heartbeatMs: opts.heartbeatMs }),
  });

  if (opts.members !== undefined && opts.pii !== undefined) {
    checkPiiKeys(opts.pii);
    registerMemberRoutes(app, {
      requireStaff,
      members: opts.members,
      staff: opts.staff,
      pii: opts.pii,
      sequencer: seq,
      clock,
    });
  }

  // --- docs -----------------------------------------------------------------

  const doc = openApiDocument();
  app.get("/v1/openapi.json", async () => doc);
  // Static mode: serve our document as-is; nothing is generated from route schemas.
  await app.register(swagger, { mode: "static", specification: { document: doc as never } });
  await app.register(swaggerUi, { routePrefix: "/docs", staticCSP: true });
  if (opts.webRoot !== undefined) web = await registerWebApp(app, opts.webRoot);

  // --- health ---------------------------------------------------------------

  app.get("/v1/health/live", async () => ({ ok: true }));
  app.get("/v1/health/ready", async (_req, reply) => {
    const h = await seq.health();
    return reply.code(h["db"] === true ? 200 : 503).send(h);
  });

  return app;
}
