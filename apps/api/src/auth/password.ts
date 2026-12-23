/**
 * Staff password hashing: argon2id (RFC 9106) from @noble/hashes, at the OWASP minimum
 * (19 MiB, 2 passes, 1 lane). Stored as a PHC string.
 */
import { argon2id } from "@noble/hashes/argon2.js";
import { randomBytes } from "@noble/hashes/utils.js";
import { base64nopad } from "@scure/base";

export interface Argon2Params {
  m: number;
  t: number;
  p: number;
}

export const DEFAULT_ARGON2: Argon2Params = { m: 19_456, t: 2, p: 1 };

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

export function hashPassword(password: string, params: Argon2Params = DEFAULT_ARGON2): string {
  const salt = randomBytes(16);
  const hash = argon2id(password, salt, { ...params, dkLen: 32 });
  return `$argon2id$v=19$m=${String(params.m)},t=${String(params.t)},p=${String(params.p)}$${base64nopad.encode(salt)}$${base64nopad.encode(hash)}`;
}

const PHC =
  /^\$argon2id\$v=19\$m=(\d{1,7}),t=(\d{1,3}),p=(\d{1,2})\$([A-Za-z0-9+/]+)\$([A-Za-z0-9+/]+)$/;

/** False for a wrong password or a malformed hash; never throws. */
export function verifyPassword(password: string, phc: string): boolean {
  const m = PHC.exec(phc);
  if (m === null) return false;
  try {
    const salt = base64nopad.decode(m[4] ?? "");
    const expected = base64nopad.decode(m[5] ?? "");
    const actual = argon2id(password, salt, {
      m: Number(m[1]),
      t: Number(m[2]),
      p: Number(m[3]),
      dkLen: expected.length,
    });
    return constantTimeEqual(actual, expected);
  } catch {
    return false;
  }
}

/** A hash to verify against when the username is unknown, so timing does not reveal it. */
export const DUMMY_HASH = hashPassword("saakshi-dummy-password");
