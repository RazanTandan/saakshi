import Fastify, { type FastifyInstance } from "fastify";
import { witnessPlugin } from "./plugin.ts";
import type { Witness } from "./witness.ts";

/** A standalone Fastify app serving one witness at the root (and the portal, if given). */
export async function buildWitnessApp(
  witness: Witness,
  logger = false,
  opts: { portalRoot?: string; sequencerUrl?: string } = {},
): Promise<FastifyInstance> {
  const app = Fastify({ logger, bodyLimit: 4 * 1024 * 1024 });
  await app.register(witnessPlugin, { witness, ...opts });
  return app;
}
