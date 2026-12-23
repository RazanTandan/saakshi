import { base64, base64urlnopad } from "@scure/base";
import { bytesToHex, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

/** A SHA-256 digest. Always exactly {@link HASH_SIZE} bytes. */
export type Hash = Uint8Array;

export const HASH_SIZE = 32;

export function isHash(value: unknown): value is Hash {
  return value instanceof Uint8Array && value.length === HASH_SIZE;
}

/** Byte-wise equality. Inputs here are public (hashes, signatures), so constant time is not needed. */
export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export const hex = {
  encode: (bytes: Uint8Array): string => bytesToHex(bytes),
  decode: (text: string): Uint8Array => hexToBytes(text),
};

/** Standard base64 with padding (RFC 4648 §4). Used for root hashes in checkpoint bodies. */
export const b64 = {
  encode: (bytes: Uint8Array): string => base64.encode(bytes),
  decode: (text: string): Uint8Array => base64.decode(text),
};

/** URL-safe base64 without padding (RFC 4648 §5). Used for signatures and public keys. */
export const b64url = {
  encode: (bytes: Uint8Array): string => base64urlnopad.encode(bytes),
  decode: (text: string): Uint8Array => base64urlnopad.decode(text),
};

export const utf8 = {
  encode: (text: string): Uint8Array => utf8ToBytes(text),
  decode: (bytes: Uint8Array): string => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
};
