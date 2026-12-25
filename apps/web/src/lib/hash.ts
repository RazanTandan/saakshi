/** SHA-256 fingerprints that bind off-log documents to ledger entries (only the hash is logged). */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { jcsBytes } from "@saakshi/shared";

export async function fileSha256Hex(file: Blob): Promise<string> {
  return bytesToHex(sha256(new Uint8Array(await file.arrayBuffer())));
}

/** The hash of a JSON value in canonical form (RFC 8785), e.g. a member's related-party record. */
export function jsonSha256Hex(value: unknown): string {
  return bytesToHex(sha256(jcsBytes(value)));
}
