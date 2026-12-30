import Fastify, { type FastifyInstance } from "fastify";
import { witnessPlugin, type WitnessPluginOptions } from "./plugin.ts";
import type { Witness } from "./witness.ts";

export interface WitnessAppOptions extends Omit<WitnessPluginOptions, "witness"> {
  /** Reverse proxies in front of this witness whose X-Forwarded-For is believed (default none). */
  trustProxyHops?: number;
}

/** A standalone Fastify app serving one witness at the root (and the portal, if given). */
export async function buildWitnessApp(
  witness: Witness,
  logger = false,
  { trustProxyHops = 0, ...opts }: WitnessAppOptions = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger,
    bodyLimit: 4 * 1024 * 1024,
    trustProxy: (_address, hop) => hop < trustProxyHops,
  });
  await app.register(witnessPlugin, { witness, ...opts });
  return app;
}
