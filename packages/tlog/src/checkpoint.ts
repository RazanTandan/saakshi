import { ed25519 } from "@noble/curves/ed25519.js";
import { b64, b64url, isHash, utf8, type Hash } from "./bytes.ts";

/**
 * Checkpoints (signed tree heads) per Spec 03 §2.
 *
 * Body, exact bytes, LF line endings, trailing newline:
 *   <logId>\n<treeSize>\n<rootHash base64 std padded>\n<timestamp RFC 3339 UTC, ms>\n
 */

export const CHECKPOINT_DOMAIN = "saakshi/v1/checkpoint\n";
export const COSIGN_DOMAIN = "saakshi/v1/cosign\n";

export const PUBLIC_KEY_SIZE = 32;
export const SIGNATURE_SIZE = 64;

const ID_PATTERN = /^[a-z0-9-]{3,64}$/;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const DECIMAL_PATTERN = /^(0|[1-9][0-9]*)$/;

export interface Checkpoint {
  readonly logId: string;
  readonly treeSize: number;
  readonly rootHash: Hash;
  readonly timestamp: string;
}

export interface Cosignature {
  readonly witnessId: string;
  readonly cosignedAt: string;
  readonly sig: Uint8Array;
}

export interface SignedCheckpoint extends Checkpoint {
  readonly sequencerSig: Uint8Array;
  readonly cosignatures: readonly Cosignature[];
}

export class CheckpointFormatError extends Error {
  override readonly name = "CheckpointFormatError";
}

function fail(message: string): never {
  throw new CheckpointFormatError(message);
}

/** logId and witnessId share one format: `[a-z0-9-]{3,64}`. */
export function isValidId(value: string): boolean {
  return ID_PATTERN.test(value);
}

/** RFC 3339 UTC with exactly millisecond precision, and a real calendar instant (no Feb 30). */
export function isValidTimestamp(value: string): boolean {
  if (!TIMESTAMP_PATTERN.test(value)) return false;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && new Date(ms).toISOString() === value;
}

function assertCheckpoint(cp: Checkpoint): void {
  if (!isValidId(cp.logId)) fail(`invalid logId: ${JSON.stringify(cp.logId)}`);
  if (!Number.isSafeInteger(cp.treeSize) || cp.treeSize < 0) {
    fail(`invalid treeSize: ${String(cp.treeSize)}`);
  }
  if (!isHash(cp.rootHash)) fail("rootHash must be 32 bytes");
  if (!isValidTimestamp(cp.timestamp)) fail(`invalid timestamp: ${JSON.stringify(cp.timestamp)}`);
}

export function encodeCheckpointBody(cp: Checkpoint): string {
  assertCheckpoint(cp);
  return `${cp.logId}\n${String(cp.treeSize)}\n${b64.encode(cp.rootHash)}\n${cp.timestamp}\n`;
}

/** Strict parser: the only accepted input is what {@link encodeCheckpointBody} would produce. */
export function parseCheckpointBody(body: string): Checkpoint {
  if (!body.endsWith("\n")) fail("body must end with a newline");
  const lines = body.slice(0, -1).split("\n");
  if (lines.length !== 4) fail(`body must have 4 lines, got ${String(lines.length)}`);
  const [logId, sizeText, rootText, timestamp] = lines as [string, string, string, string];

  if (!DECIMAL_PATTERN.test(sizeText)) fail(`invalid treeSize: ${JSON.stringify(sizeText)}`);
  const treeSize = Number(sizeText);

  let rootHash: Uint8Array;
  try {
    rootHash = b64.decode(rootText);
  } catch {
    fail("rootHash is not valid base64");
  }
  if (b64.encode(rootHash) !== rootText) fail("rootHash is not canonical base64");

  const cp: Checkpoint = { logId, treeSize, rootHash, timestamp };
  assertCheckpoint(cp);
  return cp;
}

function checkpointMessage(cp: Checkpoint): Uint8Array {
  return utf8.encode(CHECKPOINT_DOMAIN + encodeCheckpointBody(cp));
}

function cosignMessage(cp: Checkpoint, witnessId: string, cosignedAt: string): Uint8Array {
  if (!isValidId(witnessId)) fail(`invalid witnessId: ${JSON.stringify(witnessId)}`);
  if (!isValidTimestamp(cosignedAt)) fail(`invalid cosignedAt: ${JSON.stringify(cosignedAt)}`);
  return utf8.encode(`${COSIGN_DOMAIN}${witnessId}\n${cosignedAt}\n${encodeCheckpointBody(cp)}`);
}

/**
 * Strict RFC 8032 verification (`zip215: false`): rejects non-canonical S and encodings,
 * so a signature has exactly one valid byte form. Never throws.
 */
function verifyEd25519(sig: Uint8Array, message: Uint8Array, publicKey: Uint8Array): boolean {
  if (sig.length !== SIGNATURE_SIZE || publicKey.length !== PUBLIC_KEY_SIZE) return false;
  try {
    return ed25519.verify(sig, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

export function signCheckpoint(cp: Checkpoint, sequencerSecretKey: Uint8Array): Uint8Array {
  return ed25519.sign(checkpointMessage(cp), sequencerSecretKey);
}

export function verifyCheckpointSignature(
  cp: Checkpoint,
  sig: Uint8Array,
  sequencerPublicKey: Uint8Array,
): boolean {
  let message: Uint8Array;
  try {
    message = checkpointMessage(cp);
  } catch {
    return false;
  }
  return verifyEd25519(sig, message, sequencerPublicKey);
}

export function cosignCheckpoint(
  cp: Checkpoint,
  witnessId: string,
  cosignedAt: string,
  witnessSecretKey: Uint8Array,
): Cosignature {
  const sig = ed25519.sign(cosignMessage(cp, witnessId, cosignedAt), witnessSecretKey);
  return { witnessId, cosignedAt, sig };
}

export function verifyCosignature(
  cp: Checkpoint,
  cosig: Cosignature,
  witnessPublicKey: Uint8Array,
): boolean {
  let message: Uint8Array;
  try {
    message = cosignMessage(cp, cosig.witnessId, cosig.cosignedAt);
  } catch {
    return false;
  }
  return verifyEd25519(cosig.sig, message, witnessPublicKey);
}

/**
 * Number of DISTINCT configured witnesses with at least one valid cosignature.
 * Unknown witnesses, bad signatures and duplicates never add to the count.
 */
export function countValidCosignatures(
  cp: Checkpoint,
  cosignatures: readonly Cosignature[],
  witnessKeys: ReadonlyMap<string, Uint8Array>,
): number {
  const valid = new Set<string>();
  for (const cosig of cosignatures) {
    if (valid.has(cosig.witnessId)) continue;
    const key = witnessKeys.get(cosig.witnessId);
    if (key !== undefined && verifyCosignature(cp, cosig, key)) valid.add(cosig.witnessId);
  }
  return valid.size;
}

export interface TrustConfig {
  readonly logId: string;
  readonly sequencerPublicKey: Uint8Array;
  readonly witnessKeys: ReadonlyMap<string, Uint8Array>;
  readonly quorum: number;
}

/**
 * A checkpoint is committed when it belongs to the expected log, carries a valid sequencer
 * signature, and has valid cosignatures from at least `quorum` distinct configured witnesses.
 */
export function isCommitted(scp: SignedCheckpoint, trust: TrustConfig): boolean {
  if (!Number.isSafeInteger(trust.quorum) || trust.quorum < 1) {
    throw new RangeError(`quorum must be a positive integer, got ${String(trust.quorum)}`);
  }
  if (scp.logId !== trust.logId) return false;
  if (!verifyCheckpointSignature(scp, scp.sequencerSig, trust.sequencerPublicKey)) return false;
  return countValidCosignatures(scp, scp.cosignatures, trust.witnessKeys) >= trust.quorum;
}

// ---------------------------------------------------------------------------
// JSON transport (Spec 03 §2). Signatures are base64url without padding.

export interface CosignatureJson {
  witnessId: string;
  cosignedAt: string;
  sig: string;
}

export interface SignedCheckpointJson {
  logId: string;
  treeSize: number;
  rootHash: string;
  timestamp: string;
  sequencerSig: string;
  cosignatures: CosignatureJson[];
}

export function signedCheckpointToJson(scp: SignedCheckpoint): SignedCheckpointJson {
  assertCheckpoint(scp);
  return {
    logId: scp.logId,
    treeSize: scp.treeSize,
    rootHash: b64.encode(scp.rootHash),
    timestamp: scp.timestamp,
    sequencerSig: b64url.encode(scp.sequencerSig),
    cosignatures: scp.cosignatures.map((c) => ({
      witnessId: c.witnessId,
      cosignedAt: c.cosignedAt,
      sig: b64url.encode(c.sig),
    })),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(obj: Record<string, unknown>, key: string): string {
  const v = obj[key];
  if (typeof v !== "string") fail(`${key} must be a string`);
  return v;
}

function decodeSig(text: string, what: string): Uint8Array {
  let sig: Uint8Array;
  try {
    sig = b64url.decode(text);
  } catch {
    fail(`${what} is not valid base64url`);
  }
  if (sig.length !== SIGNATURE_SIZE) fail(`${what} must be ${String(SIGNATURE_SIZE)} bytes`);
  return sig;
}

/** Parses untrusted JSON (already `JSON.parse`d). Validates shape only, not signatures. */
export function signedCheckpointFromJson(value: unknown): SignedCheckpoint {
  if (!isRecord(value)) fail("checkpoint must be an object");
  const treeSize = value["treeSize"];
  if (typeof treeSize !== "number") fail("treeSize must be a number");
  const rootText = str(value, "rootHash");
  // Reuse the strict body parser so JSON and body forms can never disagree.
  const cp = parseCheckpointBody(
    `${str(value, "logId")}\n${String(treeSize)}\n${rootText}\n${str(value, "timestamp")}\n`,
  );
  const rawCosigs = value["cosignatures"];
  if (!Array.isArray(rawCosigs)) fail("cosignatures must be an array");
  const cosignatures = rawCosigs.map((raw: unknown, i): Cosignature => {
    if (!isRecord(raw)) fail(`cosignatures[${String(i)}] must be an object`);
    const witnessId = str(raw, "witnessId");
    const cosignedAt = str(raw, "cosignedAt");
    if (!isValidId(witnessId)) fail(`cosignatures[${String(i)}].witnessId is invalid`);
    if (!isValidTimestamp(cosignedAt)) fail(`cosignatures[${String(i)}].cosignedAt is invalid`);
    return {
      witnessId,
      cosignedAt,
      sig: decodeSig(str(raw, "sig"), `cosignatures[${String(i)}].sig`),
    };
  });
  return {
    ...cp,
    sequencerSig: decodeSig(str(value, "sequencerSig"), "sequencerSig"),
    cosignatures,
  };
}
