/**
 * Serves the member portal (apps/web/dist-portal) from this witness's own origin (ADR-0006,
 * Spec 01 J9): the page that checks the coop must not come from the coop. The page may connect
 * only to itself and to the configured witnesses, so injected markup cannot send a member's
 * card anywhere else.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

export function portalCsp(witnessUrls: readonly string[]): string {
  const origins = new Set<string>();
  for (const url of witnessUrls) {
    if (/^https?:\/\//.test(url)) origins.add(new URL(url).origin);
  }
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    `connect-src ${["'self'", ...[...origins].sort()].join(" ")}`,
    "font-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join("; ");
}

/** Registers `/portal/` (the page) and `/portal/assets/` inside the caller's prefix. */
export async function registerPortal(
  app: FastifyInstance,
  root: string,
  witnessUrls: readonly string[],
): Promise<void> {
  const pageFile = join(root, "portal.html");
  if (!existsSync(pageFile)) throw new Error(`member portal not built: ${pageFile} is missing`);
  const page = readFileSync(pageFile);
  const csp = portalCsp(witnessUrls);

  await app.register(async (scope) => {
    await scope.register(fastifyStatic, {
      root: join(root, "assets"),
      prefix: "/portal/assets/",
      index: false,
      immutable: true,
      maxAge: "365d",
      decorateReply: false,
    });
  });
  // The page uses relative asset URLs, so it must be addressed with its trailing slash.
  app.get("/portal", async (req, reply) => reply.redirect(`${req.url.split("?")[0] ?? ""}/`));
  app.get("/portal/", async (_req, reply) =>
    reply
      .header("content-security-policy", csp)
      .header("permissions-policy", "camera=(self), microphone=(), geolocation=()")
      .header("referrer-policy", "no-referrer")
      .header("cache-control", "no-cache")
      .type("text/html; charset=utf-8")
      .send(page),
  );
}
