/**
 * Member card (Spec 03 §6). The card holds a 16-byte random secret; the ledger only ever sees
 * `accountRef = base64url(SHA-256("saakshi/v1/account\n" ‖ secret))`. Shared by the API, which
 * prints cards, and the member portal, which reads them in the browser.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { base32crockford, base64urlnopad } from "@scure/base";

export const CARD_SECRET_SIZE = 16;
export const CARD_QR_PREFIX = "saakshi:card:v1:";
const CARD_DOMAIN = new TextEncoder().encode("saakshi/v1/account\n");

export function accountRefFromSecret(secret: Uint8Array): string {
  const input = new Uint8Array(CARD_DOMAIN.length + secret.length);
  input.set(CARD_DOMAIN);
  input.set(secret, CARD_DOMAIN.length);
  return base64urlnopad.encode(sha256(input));
}

export interface CardCodes {
  /** What the QR code holds. */
  qrPayload: string;
  /** The same secret for typing: 26 Crockford base32 characters in groups of 4. */
  fallbackCode: string;
}

export function cardCodes(secret: Uint8Array): CardCodes {
  if (secret.length !== CARD_SECRET_SIZE) throw new RangeError("card secret must be 16 bytes");
  return {
    qrPayload: `${CARD_QR_PREFIX}${base64urlnopad.encode(secret)}`,
    fallbackCode: (base32crockford.encode(secret).match(/.{1,4}/g) ?? []).join("-"),
  };
}

/**
 * The secret from what a member scanned, pasted or typed: the QR payload, or the backup code
 * with or without dashes and spaces, in any case (Crockford: O reads as 0, I and L as 1).
 * `null` if it is neither.
 */
export function parseCardInput(text: string): Uint8Array | null {
  const input = text.trim();
  try {
    if (input.startsWith(CARD_QR_PREFIX)) {
      const secret = base64urlnopad.decode(input.slice(CARD_QR_PREFIX.length));
      return secret.length === CARD_SECRET_SIZE ? secret : null;
    }
    const compact = input.replace(/[\s-]/g, "").toUpperCase();
    if (compact.length !== 26) return null;
    const secret = base32crockford.decode(compact);
    return secret.length === CARD_SECRET_SIZE ? secret : null;
  } catch {
    return null;
  }
}
