/** @saakshi/shared: code shared by the API, witnesses and the browser portal. */
export { CanonicalizationError, canonicalizeJson, jcs, jcsBytes, type JsonValue } from "./jcs.ts";
export { isInstant, parseInstant } from "./time.ts";
export {
  accountRefFromSecret,
  CARD_QR_PREFIX,
  CARD_SECRET_SIZE,
  type CardCodes,
  cardCodes,
  parseCardInput,
} from "./card.ts";
export {
  type Entry,
  ENTRY_DOMAIN,
  entryLeafData,
  entrySigInput,
  type SignedJson,
  signEntry,
  verifyEntrySignature,
} from "./entry.ts";
export * from "./schemas.ts";
