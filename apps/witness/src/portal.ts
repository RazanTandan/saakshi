/**
 * Serves the member portal and the oversight app (apps/web/dist-portal) from this witness's own
 * origin (ADR-0006, Spec 01 J9, Spec 05 T28): the pages that check the coop must not come from
 * the coop. The portal may connect only to itself and to the configured witnesses, so injected
 * markup cannot send a member's card anywhere else; the oversight app may also reach the
 * sequencer, where it submits signed entries.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance } from "fastify";

/** `extraUrls`: more origins the page may connect to (the oversight app adds the sequencer). */
export function portalCsp(
  witnessUrls: readonly string[],
  extraUrls: readonly string[] = [],
): string {
  const origins = new Set<string>();
  for (const url of [...witnessUrls, ...extraUrls]) {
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

async function servePage(
  app: FastifyInstance,
  root: string,
  name: "portal" | "oversight",
  csp: string,
  permissions: string,
): Promise<void> {
  const page = readFileSync(join(root, `${name}.html`));
  await app.register(async (scope) => {
    await scope.register(fastifyStatic, {
      root: join(root, "assets"),
      prefix: `/${name}/assets/`,
      index: false,
      immutable: true,
      maxAge: "365d",
      decorateReply: false,
    });
  });
  // The page uses relative asset URLs, so it must be addressed with its trailing slash.
  app.get(`/${name}`, async (req, reply) => reply.redirect(`${req.url.split("?")[0] ?? ""}/`));
  app.get(`/${name}/`, async (_req, reply) =>
    reply
      .header("content-security-policy", csp)
      .header("permissions-policy", permissions)
      .header("referrer-policy", "no-referrer")
      .header("cache-control", "no-cache")
      .type("text/html; charset=utf-8")
      .send(page),
  );
}

/**
 * Registers `/portal/` and, when it was built, `/oversight/` (each with its `assets/`) inside
 * the caller's prefix. `sequencerUrl` is where the oversight app submits entries ("" when it is
 * this same origin).
 */
export async function registerPortal(
  app: FastifyInstance,
  root: string,
  witnessUrls: readonly string[],
  sequencerUrl: string | null = null,
): Promise<void> {
  const pageFile = join(root, "portal.html");
  if (!existsSync(pageFile)) throw new Error(`member portal not built: ${pageFile} is missing`);
  await servePage(
    app,
    root,
    "portal",
    portalCsp(witnessUrls),
    "camera=(self), microphone=(), geolocation=()",
  );
  if (existsSync(join(root, "oversight.html"))) {
    const extra = sequencerUrl === null ? [] : [sequencerUrl];
    await servePage(
      app,
      root,
      "oversight",
      portalCsp(witnessUrls, extra),
      "camera=(), microphone=(), geolocation=()",
    );
  }
}
