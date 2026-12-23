/** RFC 9457 problem details. `type` is a relative URI, resolved against the API's own origin. */
import type { FastifyReply } from "fastify";

const TITLES: Record<string, string> = {
  unauthenticated: "Not signed in",
  forbidden: "Not allowed",
  csrf: "Missing or wrong CSRF token",
  "rate-limited": "Too many requests",
  validation: "Invalid request",
  "not-found": "Not found",
  "read-only-mode": "The ledger is read-only",
  conflict: "Conflict",
};

export function problem(
  reply: FastifyReply,
  status: number,
  code: string,
  detail?: string,
  extra: Record<string, unknown> = {},
): FastifyReply {
  return reply
    .code(status)
    .type("application/problem+json")
    .send({
      type: `/problems/${code}`,
      title: TITLES[code] ?? code.replaceAll("-", " "),
      status,
      code,
      ...(detail === undefined ? {} : { detail }),
      ...extra,
    });
}
