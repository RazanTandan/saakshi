/**
 * Member portal verification (Spec 01 J9, Spec 03 §10), run entirely in the member's browser.
 *
 * Trust: the network keys come from the witness that served this page (`/v1/network`), which
 * is also the origin of this code, so trusting one and not the other would add nothing. The
 * coop's server is not involved at all, so this works with the coop API down.
 *
 * 1. Fetch the account from the serving witness ("primary"): entries, inclusion proofs and the
 *    committed checkpoint they are proven against.
 * 2. That checkpoint must be signed by the sequencer and cosigned by >= quorum witnesses.
 * 3. Every entry must be included in it (RFC 9162 inclusion proof).
 * 4. A second witness's latest checkpoint must be consistent with it (no fork), and
 * 5. the second witness must report the same entries for the account (completeness), with
 *    valid proofs of its own.
 * 6. The balance is recomputed from the verified entries (`accountView`), never taken from a
 *    server.
 *
 * Known limit (Spec 03 §10): completeness relies on at least one of the two witnesses asked
 * being honest about which entries touch the account.
 */
import { accountView, type AccountView } from "@saakshi/rules";
import { entryLeafData, zEntry, type Entry } from "@saakshi/shared";
import {
  b64,
  b64url,
  bytesEqual,
  countValidCosignatures,
  isCommitted,
  leafHash,
  signedCheckpointFromJson,
  verifyCheckpointSignature,
  verifyConsistency,
  verifyInclusion,
  type SignedCheckpoint,
  type TrustConfig,
} from "@saakshi/tlog";

export interface PortalWitness {
  id: string;
  publicKey: string;
  /** Absolute, or relative to the page (co-hosted demo). */
  url: string;
}

/** What `GET {witness}/v1/network` returns. */
export interface PortalConfig {
  logId: string;
  sequencerPublicKey: string;
  quorum: number;
  witnesses: PortalWitness[];
  /** The witness that served this page. */
  self: string;
  proposalTtlSec: number;
  /** Where the sequencer is ("" for this origin). The portal never uses it to verify anything. */
  sequencerUrl?: string | null;
}

/** GETs JSON; rejects on network errors and non-2xx answers (`status` set when known). */
export type FetchJson = (url: string) => Promise<unknown>;

export class FetchError extends Error {
  override readonly name = "FetchError";
  readonly status: number | undefined;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

export type ProblemCode =
  | "bad-checkpoint" // not signed by the sequencer, or too few valid cosignatures
  | "wrong-log" // an entry or checkpoint from another log
  | "bad-proof" // an entry is not in the checkpoint
  | "fork" // two witnesses hold checkpoints that cannot both be true
  | "incomplete" // the two witnesses disagree on which entries touch the account
  | "missing-entries" // the entries refer to entries that were not supplied
  | "no-second-witness" // no other witness answered: nothing to cross-check against
  | "bad-response"; // a witness answered with something that is not a valid reply

export interface Problem {
  code: ProblemCode;
  witnessId?: string;
  detail: string;
}

export interface CheckpointSummary {
  witnessId: string;
  treeSize: number;
  timestamp: string;
  rootHash: string;
  cosignedBy: string[];
}

export type Verdict = "verified" | "warning" | "unavailable";

export interface VerificationReport {
  verdict: Verdict;
  accountRef: string;
  problems: Problem[];
  primary?: CheckpointSummary;
  secondary?: CheckpointSummary;
  view?: AccountView;
}

interface AccountReply {
  checkpoint: SignedCheckpoint;
  entries: { entry: Entry; proof: Uint8Array[] }[];
}

const MAX_REKEY_HOPS = 5;

export function trustOf(config: PortalConfig): TrustConfig {
  return {
    logId: config.logId,
    sequencerPublicKey: b64url.decode(config.sequencerPublicKey),
    witnessKeys: new Map(config.witnesses.map((w) => [w.id, b64url.decode(w.publicKey)])),
    quorum: config.quorum,
  };
}

function summary(witnessId: string, cp: SignedCheckpoint, trust: TrustConfig): CheckpointSummary {
  const cosignedBy = [
    ...new Set(
      cp.cosignatures
        .filter((c) => countValidCosignatures(cp, [c], trust.witnessKeys) === 1)
        .map((c) => c.witnessId),
    ),
  ].sort();
  return {
    witnessId,
    treeSize: cp.treeSize,
    timestamp: cp.timestamp,
    rootHash: b64.encode(cp.rootHash),
    cosignedBy,
  };
}

class Invalid extends Error {
  readonly code: ProblemCode;
  constructor(code: ProblemCode, detail: string) {
    super(detail);
    this.code = code;
  }
}

function parseAccountReply(value: unknown, trust: TrustConfig): AccountReply {
  const v = value as { checkpoint?: unknown; entries?: unknown } | null;
  if (typeof v !== "object" || v === null || !Array.isArray(v.entries)) {
    throw new Invalid("bad-response", "account reply has no entries list");
  }
  let checkpoint: SignedCheckpoint;
  try {
    checkpoint = signedCheckpointFromJson(v.checkpoint);
  } catch (err) {
    throw new Invalid("bad-response", `checkpoint: ${(err as Error).message}`);
  }
  if (checkpoint.logId !== trust.logId) {
    throw new Invalid("wrong-log", `checkpoint is for log ${checkpoint.logId}`);
  }
  if (!isCommitted(checkpoint, trust)) {
    throw new Invalid(
      "bad-checkpoint",
      `checkpoint ${String(checkpoint.treeSize)} lacks a valid sequencer signature or ${String(trust.quorum)} witness cosignatures`,
    );
  }
  const entries = (v.entries as unknown[]).map((raw) => {
    const item = raw as { entry?: unknown; proof?: unknown };
    const parsed = zEntry.safeParse(item.entry);
    if (!parsed.success || !Array.isArray(item.proof)) {
      throw new Invalid("bad-response", "an entry or its proof is malformed");
    }
    // Hash the wire form exactly as served (amounts as strings), as the log did.
    const entry = item.entry as Entry;
    if (entry.signed.logId !== trust.logId) {
      throw new Invalid("wrong-log", `entry ${String(entry.seq)} is for another log`);
    }
    let proof: Uint8Array[];
    try {
      proof = (item.proof as unknown[]).map((p) => b64.decode(String(p)));
    } catch {
      throw new Invalid("bad-response", `proof of entry ${String(entry.seq)} is not base64`);
    }
    const leaf = leafHash(entryLeafData(entry));
    if (!verifyInclusion(leaf, entry.seq, checkpoint.treeSize, proof, checkpoint.rootHash)) {
      throw new Invalid(
        "bad-proof",
        `entry ${String(entry.seq)} is not included in checkpoint ${String(checkpoint.treeSize)}`,
      );
    }
    return { entry, proof };
  });
  return { checkpoint, entries };
}

function witnessUrl(config: PortalConfig, id: string, base: string): string {
  const w = config.witnesses.find((x) => x.id === id);
  if (w === undefined) throw new Error(`unknown witness ${id}`);
  return new URL(w.url.endsWith("/") ? w.url : `${w.url}/`, base).href.replace(/\/$/, "");
}

/**
 * Runs the whole verification. Never throws for anything a witness sends: problems are
 * reported in the result. `base` resolves relative witness URLs (the page's URL).
 */
export async function verifyAccount(
  config: PortalConfig,
  accountRef: string,
  fetchJson: FetchJson,
  base: string,
): Promise<VerificationReport> {
  const trust = trustOf(config);
  const problems: Problem[] = [];
  const url = (id: string, path: string) => `${witnessUrl(config, id, base)}${path}`;
  const accountPath = (ref: string) => `/v1/accounts/${encodeURIComponent(ref)}`;

  // 1-3. The serving witness.
  const self = config.self;
  let primary: AccountReply;
  try {
    primary = parseAccountReply(await fetchJson(url(self, accountPath(accountRef))), trust);
  } catch (err) {
    if (err instanceof Invalid) {
      return {
        verdict: "warning",
        accountRef,
        problems: [{ code: err.code, witnessId: self, detail: err.message }],
      };
    }
    return { verdict: "unavailable", accountRef, problems: [] };
  }
  const report: VerificationReport = {
    verdict: "verified",
    accountRef,
    problems,
    primary: summary(self, primary.checkpoint, trust),
  };

  // 4-5. A second witness, trying each other one in order until one answers.
  const others = config.witnesses.map((w) => w.id).filter((id) => id !== self);
  let second: { id: string; reply: AccountReply } | undefined;
  for (const id of others) {
    try {
      const head = signedCheckpointFromJson(await fetchJson(url(id, "/v1/checkpoint")));
      await checkConsistency(id, head);
      const reply = parseAccountReply(await fetchJson(url(id, accountPath(accountRef))), trust);
      second = { id, reply };
      report.secondary = summary(id, head, trust);
      break;
    } catch (err) {
      if (err instanceof Invalid) {
        problems.push({ code: err.code, witnessId: id, detail: err.message });
        break; // a witness that answered wrongly is a finding, not an outage
      }
      if (err instanceof Error && err.name === "CheckpointFormatError") {
        problems.push({ code: "bad-response", witnessId: id, detail: err.message });
        break;
      }
      // unreachable: try the next witness
    }
  }
  if (second === undefined && problems.length === 0) {
    problems.push({
      code: "no-second-witness",
      detail: "no other witness answered, so the account could not be cross-checked",
    });
  }

  /** The other witness's head must extend, or be extended by, the primary's checkpoint. */
  async function checkConsistency(id: string, head: SignedCheckpoint): Promise<void> {
    const a = primary.checkpoint;
    if (head.logId !== trust.logId) throw new Invalid("wrong-log", `${id} serves another log`);
    if (!verifyCheckpointSignature(head, head.sequencerSig, trust.sequencerPublicKey)) {
      throw new Invalid("bad-checkpoint", `${id}'s checkpoint is not signed by the sequencer`);
    }
    if (head.treeSize === a.treeSize) {
      if (!bytesEqual(head.rootHash, a.rootHash)) {
        throw new Invalid("fork", `${self} and ${id} hold different trees of the same size`);
      }
      return;
    }
    const [small, large, holder] = head.treeSize > a.treeSize ? [a, head, id] : [head, a, self];
    const reply = (await fetchJson(
      url(
        holder,
        `/v1/proofs/consistency?first=${String(small.treeSize)}&second=${String(large.treeSize)}`,
      ),
    )) as { proof?: unknown };
    let proof: Uint8Array[];
    try {
      if (!Array.isArray(reply.proof)) throw new Error("no proof");
      proof = reply.proof.map((p) => b64.decode(String(p)));
    } catch {
      throw new Invalid("bad-response", `${holder} sent no usable consistency proof`);
    }
    if (!verifyConsistency(small.treeSize, large.treeSize, proof, small.rootHash, large.rootHash)) {
      throw new Invalid(
        "fork",
        `checkpoints ${String(small.treeSize)} (${small === a ? self : id}) and ${String(large.treeSize)} are not consistent`,
      );
    }
  }

  // 5. Completeness: both witnesses must list the same entries, up to the smaller checkpoint.
  const bySeq = new Map<number, Entry>();
  for (const { entry } of primary.entries) bySeq.set(entry.seq, entry);
  if (second !== undefined) {
    const limit = Math.min(primary.checkpoint.treeSize, second.reply.checkpoint.treeSize);
    const seqsOf = (r: AccountReply) =>
      r.entries
        .map((e) => e.entry.seq)
        .filter((s) => s < limit)
        .sort((x, y) => x - y)
        .join(",");
    if (seqsOf(primary) !== seqsOf(second.reply)) {
      problems.push({
        code: "incomplete",
        witnessId: second.id,
        detail: `${self} lists entries [${seqsOf(primary)}] but ${second.id} lists [${seqsOf(second.reply)}]`,
      });
    }
    // Both sets are proven, so use them all: an omission by one witness cannot hide an entry.
    for (const { entry } of second.reply.entries) {
      if (entry.seq < primary.checkpoint.treeSize) bySeq.set(entry.seq, entry);
    }
  }

  // 6. Replay; follow card replacements back to the accounts they came from.
  const nowMs = Date.parse(primary.checkpoint.timestamp);
  const fetched = new Set([accountRef]);
  let view = accountView({
    accountRef,
    entries: [...bySeq.values()],
    nowMs,
    proposalTtlSec: config.proposalTtlSec,
  });
  for (let hop = 0; hop < MAX_REKEY_HOPS && view.predecessors.length > 0; hop++) {
    for (const ref of view.predecessors) {
      if (fetched.has(ref)) continue;
      fetched.add(ref);
      try {
        const r = parseAccountReply(await fetchJson(url(self, accountPath(ref))), trust);
        for (const { entry } of r.entries) {
          if (entry.seq < primary.checkpoint.treeSize) bySeq.set(entry.seq, entry);
        }
      } catch (err) {
        problems.push({
          code: err instanceof Invalid ? err.code : "missing-entries",
          witnessId: self,
          detail: `could not load the replaced card's account: ${(err as Error).message}`,
        });
      }
    }
    view = accountView({
      accountRef,
      entries: [...bySeq.values()],
      nowMs,
      proposalTtlSec: config.proposalTtlSec,
    });
  }
  if (view.missingSeqs.length > 0 || view.predecessors.some((p) => !fetched.has(p))) {
    problems.push({
      code: "missing-entries",
      witnessId: self,
      detail: `entries referred to but not supplied: [${view.missingSeqs.join(",")}]`,
    });
  }
  report.view = view;
  report.verdict = problems.length === 0 ? "verified" : "warning";
  return report;
}

/** Text a member can copy and send to the regulator when something is wrong. */
export function reportText(r: VerificationReport, at: string): string {
  const lines = [
    `Saakshi verification report (${at})`,
    `Account: ${r.accountRef}`,
    `Verdict: ${r.verdict}`,
  ];
  for (const cp of [r.primary, r.secondary]) {
    if (cp !== undefined) {
      lines.push(
        `Checkpoint from ${cp.witnessId}: size ${String(cp.treeSize)}, root ${cp.rootHash}, ${cp.timestamp}, cosigned by ${cp.cosignedBy.join(", ")}`,
      );
    }
  }
  for (const p of r.problems) {
    lines.push(
      `Problem: ${p.code}${p.witnessId === undefined ? "" : ` (${p.witnessId})`}: ${p.detail}`,
    );
  }
  return lines.join("\n");
}
