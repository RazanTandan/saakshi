/**
 * What the oversight app (REGULATOR, AUDITOR, GOVERNOR) needs beyond the staff app's signing
 * code: where things are, whose key a file holds, and how a veto reaches the ledger.
 *
 * The page is served by the person's own witness (Spec 05, threat T28). It reads that witness's
 * replay, never the cooperative's, and submits signed entries cross-origin to the sequencer.
 * A veto also goes straight to every witness (Spec 03 §8), so a sequencer that sits on it is
 * noticed: each witness raises VETO_NOT_SEQUENCED if the veto is not logged in time.
 */
import { base64urlnopad } from "@scure/base";
import { ed25519 } from "@noble/curves/ed25519.js";
import type { Proposal } from "@saakshi/rules";
import { Api, ApiError } from "../lib/api.ts";
import { parseKeyFile, type KeyFile } from "../lib/keystore.ts";
import { signIntent, type SignedIntent, type Signer } from "../lib/signer.ts";

export const OVERSIGHT_ROLES = ["REGULATOR", "AUDITOR", "GOVERNOR"] as const;
export type OversightRole = (typeof OVERSIGHT_ROLES)[number];

/** GET /v1/network from the serving witness. */
export interface OversightConfig {
  logId: string;
  quorum: number;
  witnesses: { id: string; publicKey: string; url: string }[];
  self: string;
  /** "" when the sequencer is this same origin (co-hosted); null when not configured. */
  sequencerUrl: string | null;
  proposalTtlSec: number | null;
  /** True for a standalone witness: its dashboard endpoints need the operator token. */
  operatorTokenRequired?: boolean;
}

/** Absolute URLs, resolved against the page (witness URLs may be relative when co-hosted). */
export interface Endpoints {
  /** The serving witness's API root, ending in "/". */
  self: string;
  witnesses: { id: string; url: string }[];
  sequencer: string | null;
}

export function endpoints(config: OversightConfig, pageUrl: string): Endpoints {
  const strip = (u: string) => u.replace(/\/+$/, "");
  return {
    self: new URL("../", pageUrl).href,
    witnesses: config.witnesses.map((w) => ({
      id: w.id,
      url: strip(new URL(w.url, pageUrl).href),
    })),
    sequencer:
      config.sequencerUrl === null
        ? null
        : strip(config.sequencerUrl === "" ? new URL(pageUrl).origin : config.sequencerUrl),
  };
}

/** GET /v1/keys/:keyId */
export interface KeyInfo {
  keyId: string;
  publicKey: string;
  role: string;
  personId: string;
  orgId: string;
  status: "ACTIVE" | "REVOKED";
}

export interface Identity {
  keyId: string;
  personId: string;
  role: OversightRole;
  orgId: string;
}

export class KeyRefusedError extends Error {
  readonly reason: "unknown" | "revoked" | "mismatch" | "role";
  constructor(reason: KeyRefusedError["reason"]) {
    super(`key refused: ${reason}`);
    this.name = "KeyRefusedError";
    this.reason = reason;
  }
}

/** `token`: this witness's operator token, sent as a Bearer token. Never sent anywhere else. */
export type FetchJson = (url: string, token?: string) => Promise<unknown>;

/**
 * Checks a key against this witness's registry: it must be ACTIVE, hold exactly this public
 * key, and belong to an oversight role. Coop roles use the coop app.
 */
export async function identify(
  file: Pick<KeyFile, "keyId" | "secretKey">,
  self: string,
  fetchJson: FetchJson,
): Promise<Identity> {
  let info: KeyInfo;
  try {
    info = (await fetchJson(`${self}v1/keys/${encodeURIComponent(file.keyId)}`)) as KeyInfo;
  } catch (err) {
    // Only the witness's own "no such key" says anything about the key.
    if (err instanceof ApiError && err.status === 404) throw new KeyRefusedError("unknown");
    throw err;
  }
  if (info.status !== "ACTIVE") throw new KeyRefusedError("revoked");
  if (base64urlnopad.encode(ed25519.getPublicKey(file.secretKey)) !== info.publicKey) {
    throw new KeyRefusedError("mismatch");
  }
  const role = OVERSIGHT_ROLES.find((r) => r === info.role);
  if (role === undefined) throw new KeyRefusedError("role");
  return { keyId: info.keyId, personId: info.personId, role, orgId: info.orgId };
}

export { parseKeyFile };

const tokenKey = (self: string) => `saakshi.operator-token:${self}`;

/** The operator token, kept for this browser tab only (sessionStorage), per witness. */
export const operatorTokens = {
  get: (self: string): string | null => sessionStorage.getItem(tokenKey(self)),
  set: (self: string, token: string): void => {
    sessionStorage.setItem(tokenKey(self), token);
  },
  clear: (self: string): void => {
    sessionStorage.removeItem(tokenKey(self));
  },
};

/** The witness's proposals are its replay's own objects, as JSON (money as strings). */
export type WitnessProposal = Omit<Proposal, "action"> & {
  action: { type: string } & Record<string, unknown>;
};

export const asProposal = (p: WitnessProposal): Proposal => p as unknown as Proposal;

/** GET /v1/summary */
export interface Summary {
  size: number;
  accounts: number;
  totalBalancesPaisa: string;
  loansOutstandingPaisa: string;
  openProposals: number;
  flaggedOpenProposals: number;
  cashVariances: { seq: number; branchId: string; expected: string; counted: string }[];
  alerts: number;
}

export interface Alert {
  id: number;
  type: string;
  severity: "info" | "warning" | "critical";
  evidence: unknown;
  at: string;
}

/** The sequencer's public intent API, cross-origin (no cookies, no CSRF token). */
export function sequencerApi(e: Endpoints, fetchImpl?: typeof fetch): Api | null {
  if (e.sequencer === null) return null;
  return new Api({ base: e.sequencer, ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }) });
}

export interface VetoDelivery {
  /** Per witness: the HTTP status of POST /v1/vetoes, or null if it could not be reached. */
  witnesses: Record<string, number | null>;
}

/** Sends a signed VETO to every witness directly (the sequencer gets it separately). */
export async function deliverVeto(
  intent: SignedIntent,
  e: Endpoints,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<VetoDelivery> {
  const replies = await Promise.all(
    e.witnesses.map(async (w) => {
      try {
        const res = await fetchImpl(`${w.url}/v1/vetoes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "omit",
          body: JSON.stringify(intent.payload),
        });
        return [w.id, res.status] as const;
      } catch {
        return [w.id, null] as const;
      }
    }),
  );
  return { witnesses: Object.fromEntries(replies) };
}

export function signVeto(signer: Signer, proposalSeq: number, reasonCode: string): SignedIntent {
  return signIntent(signer, "VETO", { proposalSeq, reasonCode });
}

/** The evidence of a LARGE_WITHDRAWAL_APPROVED alert (ADR-0021). */
export interface LargeWithdrawal {
  proposalSeq: number;
  amountPaisa: string;
  proposedBy: string;
  approvedBy: string[];
  vetoUntil: string;
}
