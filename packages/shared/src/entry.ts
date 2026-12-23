/**
 * Entry signing (Spec 02 §2):
 *   SIG_INPUT = utf8("saakshi/v1/entry\n") ‖ utf8(JCS(signed))
 * The Merkle leaf data is utf8(JCS({seq, signed, sig})) (Spec 03 §1).
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { base64urlnopad } from "@scure/base";
import { jcs, jcsBytes, type JsonValue } from "./jcs.ts";
import type { EntryKind } from "./schemas.ts";

export const ENTRY_DOMAIN = "saakshi/v1/entry\n";

/** The signed part of an entry, in wire (JSON) form. */
export interface SignedJson {
  v: 1;
  logId: string;
  intentId: string;
  kind: EntryKind;
  keyId: string;
  signedAt: string;
  body: JsonValue;
}

export interface Entry {
  seq: number;
  signed: SignedJson;
  sig: string;
}

export function entrySigInput(signed: SignedJson): Uint8Array {
  return new TextEncoder().encode(ENTRY_DOMAIN + jcs(signed));
}

/** Signs `signed` and returns the full entry. Throws if `signed` is not canonicalizable. */
export function signEntry(seq: number, signed: SignedJson, secretKey: Uint8Array): Entry {
  const sig = ed25519.sign(entrySigInput(signed), secretKey);
  return { seq, signed, sig: base64urlnopad.encode(sig) };
}

/**
 * Strict RFC 8032 verification (`zip215: false`). Returns false, never throws, for any malformed
 * signature, key or non-canonicalizable payload.
 */
export function verifyEntrySignature(
  signed: SignedJson,
  sig: string,
  publicKey: Uint8Array,
): boolean {
  try {
    const sigBytes = base64urlnopad.decode(sig);
    if (sigBytes.length !== 64 || publicKey.length !== 32) return false;
    return ed25519.verify(sigBytes, entrySigInput(signed), publicKey, { zip215: false });
  } catch {
    return false;
  }
}

/** Merkle leaf data for an entry. */
export function entryLeafData(entry: Entry): Uint8Array {
  return jcsBytes({ seq: entry.seq, signed: entry.signed, sig: entry.sig });
}
