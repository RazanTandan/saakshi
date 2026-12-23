/**
 * Builds and signs ledger entries in the browser with the shared code the sequencer and the
 * witnesses verify with (`@saakshi/shared`): the signature covers
 * "saakshi/v1/entry\n" + JCS(signed), never the server-assigned seq.
 */
import { randomBytes } from "@noble/hashes/utils.js";
import { signEntry, type SignedJson } from "@saakshi/shared";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A ULID: 48-bit millisecond time + 80 random bits, Crockford base32. Used as the intentId. */
export function ulid(nowMs: number = Date.now()): string {
  let time = "";
  let t = nowMs;
  for (let i = 0; i < 10; i++) {
    time = CROCKFORD.charAt(t % 32) + time;
    t = Math.floor(t / 32);
  }
  let rand = "";
  for (const b of randomBytes(16)) rand += CROCKFORD.charAt(b % 32);
  return time + rand;
}

export interface Signer {
  logId: string;
  keyId: string;
  secretKey: Uint8Array;
}

export interface SignedIntent {
  intentId: string;
  /** The POST /v1/intents body. */
  payload: { signed: SignedJson; sig: string };
}

export function signIntent(
  signer: Signer,
  kind: SignedJson["kind"],
  body: Record<string, unknown>,
  nowMs: number = Date.now(),
): SignedIntent {
  const signed: SignedJson = {
    v: 1,
    logId: signer.logId,
    intentId: ulid(nowMs),
    kind,
    keyId: signer.keyId,
    signedAt: new Date(nowMs).toISOString(),
    body: body as SignedJson["body"],
  };
  const entry = signEntry(0, signed, signer.secretKey);
  return { intentId: signed.intentId, payload: { signed: entry.signed, sig: entry.sig } };
}
