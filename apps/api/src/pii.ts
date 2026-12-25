/**
 * Member PII protection (Spec 04 §1, §3) and member cards (Spec 03 §6).
 * PII never goes on the log. At rest: AES-256-GCM with a random 96-bit nonce per value.
 * NIDs also get an HMAC-SHA256 so "one NID, one member" is enforced without the plaintext.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { hmac } from "@noble/hashes/hmac.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { accountRefFromSecret, cardCodes } from "@saakshi/shared";

export interface PiiKeys {
  /** 32 bytes, AES-256-GCM. */
  encKey: Uint8Array;
  /** 32 bytes, HMAC-SHA256 for lookups. */
  hmacKey: Uint8Array;
}

export function checkPiiKeys(keys: PiiKeys): void {
  if (keys.encKey.length !== 32 || keys.hmacKey.length !== 32) {
    throw new Error("PII keys must be 32 bytes each");
  }
}

/** nonce(12) ‖ ciphertext ‖ tag(16) */
export function encrypt(keys: PiiKeys, plaintext: Uint8Array): Uint8Array {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keys.encKey, nonce);
  const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return new Uint8Array(Buffer.concat([nonce, body, cipher.getAuthTag()]));
}

export function decrypt(keys: PiiKeys, blob: Uint8Array): Uint8Array {
  if (blob.length < 28) throw new Error("ciphertext too short");
  const decipher = createDecipheriv("aes-256-gcm", keys.encKey, blob.subarray(0, 12));
  decipher.setAuthTag(blob.subarray(blob.length - 16));
  return new Uint8Array(
    Buffer.concat([decipher.update(blob.subarray(12, blob.length - 16)), decipher.final()]),
  );
}

export const encryptText = (keys: PiiKeys, text: string): Uint8Array =>
  encrypt(keys, new TextEncoder().encode(text));
export const decryptText = (keys: PiiKeys, blob: Uint8Array): string =>
  new TextDecoder().decode(decrypt(keys, blob));

/** NIDs are compared case-insensitively, ignoring spaces and dashes. */
export function normalizeNid(nid: string): string {
  return nid.replace(/[\s-]/g, "").toUpperCase();
}

export function nidHmac(keys: PiiKeys, nid: string): Uint8Array {
  return hmac(sha256, keys.hmacKey, new TextEncoder().encode(normalizeNid(nid)));
}

// ---------------------------------------------------------------------------
// Member card

export interface Card {
  accountRef: string;
  qrPayload: string;
  fallbackCode: string;
}

/** A fresh card. The secret exists only in the returned card; the server keeps accountRef. */
export function newCard(): Card {
  const secret = new Uint8Array(randomBytes(16));
  return {
    accountRef: accountRefFromSecret(secret),
    ...cardCodes(secret),
  };
}

// ---------------------------------------------------------------------------
// KYC files

const SIGNATURES: [string, number[]][] = [
  ["image/jpeg", [0xff, 0xd8, 0xff]],
  ["image/png", [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ["application/pdf", [0x25, 0x50, 0x44, 0x46, 0x2d]],
];

export const KYC_MAX_BYTES = 2 * 1024 * 1024;

/** The declared type must be allowed and match the file's first bytes. */
export function kycTypeMatches(mime: string, bytes: Uint8Array): boolean {
  const sig = SIGNATURES.find(([m]) => m === mime)?.[1];
  return sig?.every((b, i) => bytes[i] === b) === true;
}
