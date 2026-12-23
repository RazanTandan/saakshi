/** Which withdrawal tier an amount falls in, from the live policy (GET /v1/config). */
import type { TierPolicy } from "./types.ts";

export function withdrawalTier(tiers: TierPolicy[], paisa: bigint): number {
  const i = tiers.findIndex((t) => t.maxPaisa === null || paisa <= BigInt(t.maxPaisa));
  return i === -1 ? tiers.length - 1 : i;
}

/** Tier 0 is paid directly; higher tiers are proposals that need approvals. */
export const isDirect = (tiers: TierPolicy[], paisa: bigint): boolean =>
  withdrawalTier(tiers, paisa) === 0 && (tiers[0]?.require.length ?? 1) === 0;
