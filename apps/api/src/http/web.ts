/**
 * Serves the built staff web app (apps/web/dist) from the API's own origin, so the session
 * cookie stays same-site and there is no CORS (03_ARCHITECTURE §13). Hashed assets are cached
 * for a year; index.html is never cached, so a new deployment is picked up on the next load.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/** The page's CSP: only same-origin code, styles, connections and images (QR codes are data: URLs). */
export const WEB_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data: blob:",
  "connect-src 'self'",
  "font-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** API, witness and docs paths never fall back to the app shell. */
const NOT_APP = /^\/(v1|w|docs)(\/|$)/;

export interface WebApp {
  /** Answers a GET for a client-side route with index.html; false if the request is not one. */
  fallback(req: FastifyRequest, reply: FastifyReply): boolean;
}

export async function registerWebApp(app: FastifyInstance, root: string): Promise<WebApp> {
  const indexFile = join(root, "index.html");
  if (!existsSync(indexFile)) throw new Error(`web app not built: ${indexFile} is missing`);
  const index = readFileSync(indexFile);

  // Encapsulated, so its reply decorators do not clash with the copy inside swagger-ui.
  await app.register(async (scope) => {
    await scope.register(fastifyStatic, {
      root: join(root, "assets"),
      prefix: "/assets/",
      index: false,
      immutable: true,
      maxAge: "365d",
    });
  });

  const sendIndex = (reply: FastifyReply) =>
    reply
      .header("content-security-policy", WEB_CSP)
      .header("cache-control", "no-cache")
      .type("text/html; charset=utf-8")
      .send(index);

  app.get("/", async (_req, reply) => sendIndex(reply));

  return {
    fallback(req, reply) {
      const path = req.url.split("?")[0] ?? "";
      if (req.method !== "GET" || NOT_APP.test(path) || path.startsWith("/assets/")) return false;
      if (!(req.headers.accept ?? "").includes("text/html")) return false;
      void sendIndex(reply);
      return true;
    },
  };
}
