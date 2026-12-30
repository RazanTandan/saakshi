/**
 * OpenAPI 3.1 description of the sequencer API (Spec 05), generated from the same zod schemas
 * the routes validate with. A test checks every route is documented and vice versa, and that
 * the committed `openapi.json` matches (any API change shows up as a diff in review).
 */
import { z } from "zod";
import { zDemoLogin, zIntent, zLogin, zNewMember, zRelatedParty, zStaffKey } from "./schemas.ts";

type Auth = "public" | "session" | "session+csrf" | "signature";

interface Op {
  method: "get" | "post";
  path: string;
  tag: string;
  summary: string;
  auth: Auth;
  roles?: string[];
  body?: z.ZodType;
  query?: Record<string, string>;
  responses: Record<number, string>;
}

const OPS: Op[] = [
  // auth and config
  {
    method: "post",
    path: "/v1/auth/login",
    tag: "auth",
    summary: "Sign in; sets the session cookie and returns a CSRF token",
    auth: "public",
    body: zLogin,
    responses: {
      200: "Signed in",
      401: "Wrong username or password",
      429: "Rate limited (5/min per IP, 20/hour per username)",
    },
  },
  {
    method: "post",
    path: "/v1/auth/logout",
    tag: "auth",
    summary: "Sign out",
    auth: "session+csrf",
    responses: { 204: "Signed out" },
  },
  {
    method: "get",
    path: "/v1/auth/me",
    tag: "auth",
    summary: "The signed-in staff member, their on-log key status and the session's CSRF token",
    auth: "session",
    responses: { 200: "Staff member" },
  },
  {
    method: "get",
    path: "/v1/config",
    tag: "auth",
    summary: "Network configuration and current policy",
    auth: "public",
    responses: { 200: "Configuration" },
  },
  // the public demo (DEMO_MODE only; otherwise 404 demo-only)
  {
    method: "get",
    path: "/v1/demo",
    tag: "demo",
    summary: "Demo personas, the demo member cards' backup codes and the current demo log",
    auth: "public",
    responses: { 200: "Demo information", 404: "Not a demo server" },
  },
  {
    method: "post",
    path: "/v1/demo/login",
    tag: "demo",
    summary:
      "Sign in as a demo persona: returns the persona's key file, and a session for coop staff",
    auth: "public",
    body: zDemoLogin,
    responses: {
      200: "Signed in",
      404: "Not a demo server, or no such persona",
      409: "The persona's key was replaced or revoked in today's demo",
      429: "Rate limited (30/min per IP)",
    },
  },
  {
    method: "post",
    path: "/v1/demo/reset",
    tag: "demo",
    summary:
      "Wipe the four databases and start a new demo log (Authorization: Bearer DEMO_RESET_TOKEN)",
    auth: "public",
    responses: { 202: "Resetting", 401: "Wrong or missing token", 404: "Not a demo server" },
  },
  {
    method: "post",
    path: "/v1/staff/me/key",
    tag: "auth",
    summary: "Register a public key, pending a GOV_ADD_KEY proposal",
    auth: "session+csrf",
    body: zStaffKey,
    responses: { 202: "Pending", 409: "Already has an active key" },
  },
  {
    method: "get",
    path: "/v1/staff",
    tag: "auth",
    summary:
      "Coop staff and key status (MANAGER, BOARD): key governance, related-party declarations",
    auth: "session",
    responses: { 200: "Staff list" },
  },
  // writes
  {
    method: "post",
    path: "/v1/intents",
    tag: "ledger",
    summary: "Submit a signed entry (authenticated by its signature; no session)",
    auth: "signature",
    body: zIntent,
    query: { dryRun: "true to validate only" },
    responses: {
      202: "Accepted, pending commit (seq is provisional until committed)",
      200: "Already known: current status, or dry-run result",
      422: "Rejected by the rules; `code` says why",
      503: "Read-only mode",
    },
  },
  {
    method: "get",
    path: "/v1/intents/{intentId}",
    tag: "ledger",
    summary: "Intent status; once committed, the checkpoint and inclusion proof",
    auth: "public",
    responses: { 200: "Status", 404: "Unknown intent" },
  },
  // reads
  {
    method: "get",
    path: "/v1/accounts/{accountRef}",
    tag: "ledger",
    summary: "Balance, holds, loans and recent entries of an account",
    auth: "session",
    responses: { 200: "Account", 404: "No such account" },
  },
  {
    method: "get",
    path: "/v1/withdrawals/today",
    tag: "ledger",
    summary: "The caller's daily limit on direct withdrawals (null: none) and what they paid today",
    auth: "session",
    responses: { 200: "Limit and total" },
  },
  {
    method: "get",
    path: "/v1/proposals",
    tag: "ledger",
    summary: "Proposals; `canApprove` marks those the caller can approve",
    auth: "session",
    query: {
      status: "open | ready | executed | vetoed | cancelled | expired",
      action: "action type",
      flag: "RELATED_PARTY | LARGE | EXPOSURE_LIMIT",
      cursor: "from nextCursor",
      limit: "1-100",
    },
    responses: { 200: "Page of proposals" },
  },
  {
    method: "get",
    path: "/v1/proposals/{seq}",
    tag: "ledger",
    summary: "One proposal",
    auth: "session",
    responses: { 200: "Proposal", 404: "Not found" },
  },
  {
    method: "get",
    path: "/v1/entries",
    tag: "ledger",
    summary: "Log entries in order",
    auth: "session",
    roles: ["MANAGER", "BOARD"],
    query: { from: "first seq", limit: "1-100" },
    responses: { 200: "Page of entries" },
  },
  {
    method: "get",
    path: "/v1/entries/{seq}",
    tag: "ledger",
    summary: "One entry; with an inclusion proof once committed",
    auth: "session",
    responses: { 200: "Entry", 404: "Not found" },
  },
  {
    method: "get",
    path: "/v1/checkpoint",
    tag: "ledger",
    summary: "Latest committed checkpoint with its cosignatures",
    auth: "public",
    responses: { 200: "Checkpoint", 404: "Nothing committed yet" },
  },
  {
    method: "get",
    path: "/v1/proofs/consistency",
    tag: "ledger",
    summary: "RFC 9162 consistency proof between two committed sizes",
    auth: "public",
    query: { first: "older size", second: "newer size" },
    responses: { 200: "Proof", 400: "Sizes out of range" },
  },
  {
    method: "get",
    path: "/v1/dashboard/summary",
    tag: "ledger",
    summary: "Coop totals, proposals and witness status",
    auth: "session",
    roles: ["MANAGER", "BOARD"],
    responses: { 200: "Summary" },
  },
  {
    method: "get",
    path: "/v1/events",
    tag: "ledger",
    summary:
      "Server-sent events: intent.committed, intent.rejected, proposal.updated, witness.status",
    auth: "session",
    responses: { 200: "text/event-stream" },
  },
  // members (PII, off-log)
  {
    method: "post",
    path: "/v1/members",
    tag: "members",
    summary: "Onboard a member; returns the card once (never stored)",
    auth: "session+csrf",
    roles: ["TELLER", "MANAGER"],
    body: zNewMember,
    responses: { 201: "Member and card", 409: "NID already registered" },
  },
  {
    method: "get",
    path: "/v1/members",
    tag: "members",
    summary: "Search by name or member number (access is logged)",
    auth: "session",
    roles: ["TELLER", "MANAGER", "BOARD"],
    query: { q: "2-60 characters" },
    responses: { 200: "Matches" },
  },
  {
    method: "get",
    path: "/v1/members/{id}",
    tag: "members",
    summary: "Member detail, NID masked (access is logged)",
    auth: "session",
    roles: ["TELLER", "MANAGER", "BOARD"],
    responses: { 200: "Member", 404: "Not found" },
  },
  {
    method: "post",
    path: "/v1/members/{id}/related-parties",
    tag: "members",
    summary: "Declare a relationship between an insider and a member",
    auth: "session+csrf",
    roles: ["BOARD", "MANAGER"],
    body: zRelatedParty,
    responses: { 201: "Declared", 404: "Member or staff not found" },
  },
  // operations
  {
    method: "get",
    path: "/v1/health/live",
    tag: "ops",
    summary: "Process liveness (never touches the database)",
    auth: "public",
    responses: { 200: "Alive" },
  },
  {
    method: "get",
    path: "/v1/health/ready",
    tag: "ops",
    summary: "Database, witnesses, committed size, mode",
    auth: "public",
    responses: { 200: "Ready", 503: "Database unreachable" },
  },
  {
    method: "get",
    path: "/v1/openapi.json",
    tag: "ops",
    summary: "This document",
    auth: "public",
    responses: { 200: "OpenAPI 3.1" },
  },
];

const PROBLEM = {
  type: "object",
  description: "RFC 9457 problem details",
  required: ["type", "title", "status", "code"],
  properties: {
    type: { type: "string" },
    title: { type: "string" },
    status: { type: "integer" },
    code: { type: "string", description: "Rules rejection code (Spec 02 §9) or API code" },
    detail: { type: "string" },
    intentId: { type: "string" },
  },
};

function security(auth: Auth): Record<string, string[]>[] | undefined {
  if (auth === "session") return [{ session: [] }];
  if (auth === "session+csrf") return [{ session: [], csrf: [] }];
  return auth === "signature" ? [] : undefined;
}

/** The route list, in Fastify's `:param` form, for the coverage test. */
export const DOCUMENTED_ROUTES = OPS.map((o) => ({
  method: o.method.toUpperCase(),
  url: o.path.replace(/\{(\w+)\}/g, ":$1"),
}));

export function openApiDocument(): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPS) {
    const params = [...op.path.matchAll(/\{(\w+)\}/g)].map((m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: { type: "string" },
    }));
    const query = Object.entries(op.query ?? {}).map(([name, description]) => ({
      name,
      in: "query",
      required: false,
      description,
      schema: { type: "string" },
    }));
    const responses = Object.fromEntries(
      Object.entries(op.responses).map(([code, description]) => [
        code,
        Number(code) >= 400
          ? {
              description,
              content: {
                "application/problem+json": { schema: { $ref: "#/components/schemas/Problem" } },
              },
            }
          : { description },
      ]),
    );
    const roles = op.roles === undefined ? "" : ` Roles: ${op.roles.join(", ")}.`;
    const auth =
      op.auth === "signature"
        ? " Authenticated by the entry signature."
        : op.auth === "public"
          ? " Public."
          : "";
    paths[op.path] ??= {};
    (paths[op.path] as Record<string, unknown>)[op.method] = {
      tags: [op.tag],
      summary: op.summary,
      description: `${op.summary}.${auth}${roles}`.trim(),
      ...(security(op.auth) === undefined ? {} : { security: security(op.auth) }),
      ...(params.length + query.length > 0 ? { parameters: [...params, ...query] } : {}),
      ...(op.body === undefined
        ? {}
        : {
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: z.toJSONSchema(op.body, { io: "input", unrepresentable: "any" }),
                },
              },
            },
          }),
      responses,
    };
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Saakshi sequencer API",
      version: "0.1.0",
      description:
        "Staff API of the Saakshi cooperative ledger. Money is in paisa as decimal strings. " +
        "Errors are RFC 9457 problems. Writes are signed entries; see docs/adr.",
    },
    tags: [
      { name: "auth", description: "Sessions, configuration and staff keys" },
      { name: "ledger", description: "Signed entries, proposals, proofs" },
      { name: "members", description: "Member PII (off-log)" },
      { name: "ops", description: "Health and documentation" },
      { name: "demo", description: "The public demo only (DEMO_MODE); see ADR-0017" },
    ],
    paths,
    components: {
      securitySchemes: {
        session: { type: "apiKey", in: "cookie", name: "saakshi_sid" },
        csrf: { type: "apiKey", in: "header", name: "X-CSRF-Token" },
      },
      schemas: { Problem: PROBLEM },
    },
  };
}
