/**
 * The public demo's routes (Spec 05 "Demo", ADR-0017). They exist only with DEMO_MODE; otherwise
 * each answers 404 `demo-only`. Persona keys are derived from DEMO_SEED and handed to anyone who
 * asks: in the demo, the personas are public on purpose. The sequencer and witness keys are not.
 */
import { timingSafeEqual } from "node:crypto";
import { sha256 } from "@noble/hashes/sha2.js";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { DEMO_TIMELOCK_SEC, encodeKey, personaKey } from "../demo/network.ts";
import { demoCards } from "../demo/seed.ts";
import { keyIdOf, PEOPLE } from "../local-network.ts";
import type { Sequencer } from "../sequencer.ts";
import type { StaffRow, StaffStore } from "../staff-store.ts";
import { problem } from "./problem.ts";
import type { RateLimiter } from "./rate-limit.ts";
import { zDemoLogin } from "./schemas.ts";

export interface DemoOptions {
  seed: Uint8Array;
  resetToken: string;
  /** Called after the reset reply is sent: wipes the databases and restarts (runtime.serve). */
  onReset: () => void;
}

/** Which witness serves each oversight persona's app. Coop staff use the staff app. */
const OVERSIGHT_HOME: Record<string, string> = {
  regulator1: "regulator",
  gov_reg: "regulator",
  auditor1: "auditor",
  gov_aud: "auditor",
  gov_fed: "federation",
};

export const personaApp = (personId: string): string => {
  const home = OVERSIGHT_HOME[personId];
  return home === undefined ? "/" : `/w/${home}/oversight/`;
};

/** Equal-time comparison of two secrets of any length (hashes first, so lengths do not leak). */
function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(sha256(new TextEncoder().encode(a)), sha256(new TextEncoder().encode(b)));
}

export interface DemoRouteDeps {
  demo: DemoOptions | undefined;
  sequencer: Sequencer;
  staff: StaffStore;
  limiter: RateLimiter;
  limited: (reply: FastifyReply, checks: [RateLimiter, string][]) => FastifyReply | null;
  startSession: (
    req: FastifyRequest,
    reply: FastifyReply,
    staff: StaffRow,
  ) => Promise<{ staff: Record<string, unknown>; csrfToken: string }>;
}

export function registerDemoRoutes(app: FastifyInstance, deps: DemoRouteDeps): void {
  const { demo, sequencer: seq } = deps;

  app.get("/v1/demo", async (_req, reply) => {
    if (demo === undefined) return problem(reply, 404, "demo-only");
    return {
      logId: seq.state.logId,
      timelockSec: DEMO_TIMELOCK_SEC,
      resetsAtUtc: "20:15",
      personas: PEOPLE.map((p) => ({
        personId: p.personId,
        displayName: p.displayName,
        role: p.role,
        orgId: p.orgId,
        app: personaApp(p.personId),
      })),
      cards: demoCards(demo.seed).map((c) => ({
        fullName: c.fullName,
        fallbackCode: c.fallbackCode,
      })),
    };
  });

  app.post("/v1/demo/login", async (req, reply) => {
    if (demo === undefined) return problem(reply, 404, "demo-only");
    const over = deps.limited(reply, [[deps.limiter, req.ip]]);
    if (over !== null) return over;
    const parsed = zDemoLogin.safeParse(req.body);
    if (!parsed.success) return problem(reply, 400, "validation", z.prettifyError(parsed.error));
    const person = PEOPLE.find((p) => p.personId === parsed.data.persona);
    if (person === undefined) return problem(reply, 404, "not-found", "No such persona");
    const keyId = keyIdOf(person.personId);
    if (seq.state.activeKeyByPerson.get(person.personId) !== keyId) {
      return problem(
        reply,
        409,
        "conflict",
        "This persona's demo key was replaced or revoked in today's demo; it returns after the nightly reset",
      );
    }
    const keyFile = {
      keyId,
      personId: person.personId,
      role: person.role,
      secretKey: encodeKey(personaKey(demo.seed, person.personId)),
    };
    const app = personaApp(person.personId);
    if (person.orgId !== "COOP") return { keyFile, app };
    const staff = await deps.staff.findByUsername(person.personId);
    if (staff?.status !== "ACTIVE") return problem(reply, 409, "conflict", "Staff login disabled");
    return { ...(await deps.startSession(req, reply, staff)), keyFile, app };
  });

  app.post("/v1/demo/reset", async (req, reply) => {
    if (demo === undefined) return problem(reply, 404, "demo-only");
    const header = req.headers.authorization ?? "";
    const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
    if (!sameSecret(token, demo.resetToken)) return problem(reply, 401, "unauthenticated");
    req.log.warn("demo reset requested");
    // The restart closes this server, so it starts only once the reply has gone out.
    reply.raw.once("finish", () => {
      demo.onReset();
    });
    return reply.code(202).send({ resetting: true, previousLogId: seq.state.logId });
  });
}
