/**
 * Witness core (Spec 03 §4, §7, §8, §11). Keeps the Merkle tree, the replayed rules state and
 * gossip heads in memory; the database is the durable copy.
 *
 * Batch acceptance is all-or-nothing: a batch is validated against COPIES of the tree and the
 * rules state, persisted in one transaction, and only then swapped into memory.
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { ed25519 } from "@noble/curves/ed25519.js";
import {
  accountsTouched,
  applyEntry,
  initialState,
  isFullyApproved,
  isLive,
  proposalAccounts,
  stateHash,
  type State,
} from "@saakshi/rules";
import {
  CanonicalizationError,
  jcs,
  verifyEntrySignature,
  zSigned,
  type SignedJson,
} from "@saakshi/shared";
import { witnessKeys, type NetworkConfig } from "@saakshi/config";
import {
  b64,
  bytesEqual,
  cosignCheckpoint,
  countValidCosignatures,
  leafHash,
  MerkleTree,
  signedCheckpointFromJson,
  signedCheckpointToJson,
  utf8,
  verifyCheckpointSignature,
  verifyCosignature,
  type Cosignature,
  type CosignatureJson,
  type Hash,
  type SignedCheckpoint,
} from "@saakshi/tlog";
import type { CheckpointRow, EntryRow, NewAlert, Severity, Store } from "./store.ts";

export const MAX_BATCH = 500;
export const LAG_ALERT_MS = 5 * 60_000;
export const VETO_SEQUENCE_DEADLINE_MS = 2 * 60_000;

export type WitnessStatus = "OK" | "DIVERGED";

export class StartupError extends Error {
  override readonly name = "StartupError";
  readonly code: "witness-id-mismatch" | "genesis-mismatch" | "corrupt-log" | "bad-config";

  constructor(
    code: "witness-id-mismatch" | "genesis-mismatch" | "corrupt-log" | "bad-config",
    message: string,
  ) {
    super(`${code}: ${message}`);
    this.code = code;
  }
}

export interface WitnessOptions {
  network: NetworkConfig;
  witnessId: string;
  secretKey: Uint8Array;
  store: Store;
  /** Epoch ms. Injectable for tests. */
  clock?: () => number;
  maxClockSkewSec?: number;
}

/** A witness reply, mapped 1:1 to HTTP by the plugin. */
export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

interface StoredCheckpoint {
  scp: SignedCheckpoint;
  mine: Cosignature | null;
  committed: boolean;
}

interface PeerHead {
  treeSize: number;
  rootHash: Hash;
  json: unknown;
  firstLagAt: number | null;
  lagAlerted: boolean;
}

/**
 * ADR-0021: the last approval of a withdrawal large enough to be vetoed. Everyone inside the
 * cooperative has now agreed, so only the outside veto is left; tell its holders while it is open.
 * Called right after an accepted APPROVE: a further one is refused, so this fires once.
 */
function largeWithdrawalApproved(state: State, proposalSeq: number): NewAlert | null {
  const p = state.proposals.get(proposalSeq);
  if (p?.action.type !== "WITHDRAWAL" || p.vetoBy.length === 0 || !isFullyApproved(p)) return null;
  return {
    type: "LARGE_WITHDRAWAL_APPROVED",
    severity: "warning",
    evidence: {
      proposalSeq,
      accountRef: p.action.accountRef,
      amountPaisa: p.action.amountPaisa.toString(),
      proposedBy: p.proposerKey,
      approvedBy: p.approvals.map((a) => a.keyId),
      vetoBy: p.vetoBy,
      vetoUntil: iso(p.eta),
    },
  };
}

interface PendingVeto {
  entry: { signed: SignedJson; sig: string };
  receivedAt: number;
  sequenced: boolean;
  alerted: boolean;
}

const iso = (ms: number): string => new Date(ms).toISOString();

function cosigToJson(c: Cosignature): CosignatureJson {
  return { witnessId: c.witnessId, cosignedAt: c.cosignedAt, sig: base64urlnopad.encode(c.sig) };
}

function cosigFromJson(v: unknown): Cosignature | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (
    typeof o["witnessId"] !== "string" ||
    typeof o["cosignedAt"] !== "string" ||
    typeof o["sig"] !== "string"
  ) {
    return null;
  }
  try {
    return {
      witnessId: o["witnessId"],
      cosignedAt: o["cosignedAt"],
      sig: base64urlnopad.decode(o["sig"]),
    };
  } catch {
    return null;
  }
}

export class Witness {
  readonly publicKey: Uint8Array;
  private readonly keys: Map<string, Uint8Array>;
  private readonly sequencerKey: Uint8Array;
  private readonly clock: () => number;
  private readonly maxSkewMs: number;

  private tree = new MerkleTree();
  private state: State;
  private readonly checkpoints = new Map<number, StoredCheckpoint>();
  private latestSize = 0;
  private status: WitnessStatus = "OK";
  private readonly peers = new Map<string, PeerHead>();
  private readonly vetoes = new Map<number, PendingVeto>();
  private gossipTimer: ReturnType<typeof setInterval> | null = null;

  private readonly opts: WitnessOptions;

  private constructor(opts: WitnessOptions) {
    this.opts = opts;
    this.publicKey = ed25519.getPublicKey(opts.secretKey);
    this.keys = witnessKeys(opts.network);
    this.sequencerKey = base64urlnopad.decode(opts.network.sequencerPublicKey);
    this.clock = opts.clock ?? Date.now;
    this.maxSkewMs = (opts.maxClockSkewSec ?? 120) * 1000;
    this.state = initialState(opts.network.logId);
  }

  get id(): string {
    return this.opts.witnessId;
  }

  /** The public network configuration this witness runs with. */
  get network(): NetworkConfig {
    return this.opts.network;
  }

  get size(): number {
    return this.tree.size;
  }

  get currentStatus(): WitnessStatus {
    return this.status;
  }

  /** Loads and verifies everything from the store (Spec 03 §11). Throws StartupError on mismatch. */
  static async open(opts: WitnessOptions): Promise<Witness> {
    const w = new Witness(opts);
    const configured = w.keys.get(opts.witnessId);
    if (configured === undefined || !bytesEqual(configured, w.publicKey)) {
      throw new StartupError("bad-config", `${opts.witnessId} is not configured with this key`);
    }
    const meta = await opts.store.loadMeta();
    if (meta === null) {
      await opts.store.insertMeta({ witnessId: opts.witnessId, genesisHash: null, status: "OK" });
    } else if (meta.witnessId !== opts.witnessId) {
      throw new StartupError("witness-id-mismatch", `database belongs to ${meta.witnessId}`);
    } else {
      w.status = meta.status === "DIVERGED" ? "DIVERGED" : "OK";
    }
    await w.replayStored();
    for (const v of await opts.store.loadPendingVetoes()) {
      const parsed = w.parseVetoEntry(v.entryJson);
      if (parsed !== null) {
        w.vetoes.set(v.proposalSeq, {
          entry: parsed,
          receivedAt: v.receivedAt.getTime(),
          sequenced: v.sequenced,
          alerted: false,
        });
      }
    }
    for (const p of await opts.store.loadPeerHeads()) {
      if (p.treeSize !== null && p.rootHash !== null) {
        w.peers.set(p.peerId, {
          treeSize: p.treeSize,
          rootHash: p.rootHash,
          json: p.checkpoint,
          firstLagAt: null,
          lagAlerted: false,
        });
      }
    }
    return w;
  }

  private async replayStored(): Promise<void> {
    const rows = await this.opts.store.loadEntries();
    const cps = await this.opts.store.loadCheckpoints();
    rows.forEach((row, i) => {
      if (row.seq !== i) throw new StartupError("corrupt-log", `gap at seq ${String(i)}`);
      const data = utf8.encode(row.entryJcs);
      if (!bytesEqual(leafHash(data), row.leafHash)) {
        throw new StartupError("corrupt-log", `leaf hash mismatch at seq ${String(i)}`);
      }
      if (i === 0 && bytesToHex(sha256(data)) !== this.opts.network.genesisHash) {
        throw new StartupError("genesis-mismatch", "stored GENESIS does not match network config");
      }
      this.tree.append(row.leafHash);
    });
    for (const c of cps) {
      if (c.treeSize > this.tree.size || !bytesEqual(this.tree.root(c.treeSize), c.rootHash)) {
        throw new StartupError(
          "corrupt-log",
          `checkpoint ${String(c.treeSize)} does not match entries`,
        );
      }
      this.checkpoints.set(c.treeSize, this.fromRow(c));
      this.latestSize = Math.max(this.latestSize, c.treeSize);
    }
    // Only now, with every root recomputed, can a stored cosignature vouch for the entries.
    const cosigned = this.cosignedSize();
    rows.forEach((row, i) => {
      const now = this.checkpoints.get(row.checkpointSize)?.scp.timestamp;
      if (now === undefined)
        throw new StartupError("corrupt-log", `no checkpoint ${String(row.checkpointSize)}`);
      const r = applyEntry(this.state, JSON.parse(row.entryJcs), {
        now,
        signatureAlreadyVerified: i < cosigned,
      });
      if (!r.ok)
        throw new StartupError("corrupt-log", `stored seq ${String(i)} rejected: ${r.code}`);
    });
  }

  /**
   * Size of the largest stored checkpoint carrying this witness's own valid cosignature (0 if
   * none). It checks every entry's signature before cosigning, so it need not repeat that for the
   * same entries (ADR-0019). Other witnesses' cosignatures do not count: this one decides alone.
   */
  private cosignedSize(): number {
    for (const size of [...this.checkpoints.keys()].sort((a, b) => b - a)) {
      const c = this.checkpoints.get(size);
      if (c?.mine?.witnessId !== this.id) continue;
      if (verifyCosignature(c.scp, c.mine, this.publicKey)) return size;
    }
    return 0;
  }

  private fromRow(c: CheckpointRow): StoredCheckpoint {
    const cosigs = Array.isArray(c.allCosignatures)
      ? c.allCosignatures.map(cosigFromJson).filter((x): x is Cosignature => x !== null)
      : [];
    return {
      scp: {
        logId: this.opts.network.logId,
        treeSize: c.treeSize,
        rootHash: c.rootHash,
        timestamp: iso(c.timestamp.getTime()),
        sequencerSig: base64urlnopad.decode(c.sequencerSig),
        cosignatures: cosigs,
      },
      mine: cosigFromJson(c.myCosignature),
      committed: c.committed,
    };
  }

  // -------------------------------------------------------------------------
  // Batch submission (Spec 03 §4)

  private async alert(type: string, severity: Severity, evidence: unknown): Promise<void> {
    await this.opts.store.addAlert(type, severity, evidence);
  }

  private async fail(
    status: number,
    code: string,
    severity: Severity,
    evidence: Record<string, unknown>,
    extra: Record<string, unknown> = {},
  ): Promise<Reply> {
    await this.alert(code.toUpperCase().replaceAll("-", "_"), severity, { code, ...evidence });
    return { status, body: { error: code, ...extra } };
  }

  private async equivocation(
    theirs: SignedCheckpoint,
    evidence: Record<string, unknown>,
  ): Promise<Reply> {
    this.status = "DIVERGED";
    await this.opts.store.setStatus("DIVERGED");
    return this.fail(409, "equivocation", "critical", {
      theirs: signedCheckpointToJson(theirs),
      ...evidence,
    });
  }

  private myCheckpointJson(size: number): unknown {
    const c = this.checkpoints.get(size);
    return c === undefined
      ? { treeSize: size, rootHash: b64.encode(this.tree.root(size)) }
      : signedCheckpointToJson(c.scp);
  }

  async submit(body: unknown): Promise<Reply> {
    if (typeof body !== "object" || body === null)
      return { status: 400, body: { error: "bad-request" } };
    const { checkpoint, entries, history } = body as {
      checkpoint?: unknown;
      entries?: unknown;
      history?: unknown;
    };
    let scp: SignedCheckpoint;
    try {
      scp = signedCheckpointFromJson(checkpoint);
    } catch (e) {
      return { status: 400, body: { error: "bad-request", detail: String(e) } };
    }
    if (!Array.isArray(entries) || entries.length > MAX_BATCH) {
      return {
        status: 400,
        body: {
          error: "bad-request",
          detail: `entries must be an array of at most ${String(MAX_BATCH)}`,
        },
      };
    }
    if (scp.logId !== this.opts.network.logId) {
      return this.fail(400, "wrong-log", "warning", { logId: scp.logId });
    }
    // 1. Sequencer signature.
    if (!verifyCheckpointSignature(scp, scp.sequencerSig, this.sequencerKey)) {
      return this.fail(401, "bad-sequencer-sig", "warning", {
        checkpoint: signedCheckpointToJson(scp),
      });
    }
    const mySize = this.tree.size;
    // 2. Same size: idempotent re-submission, or equivocation.
    if (scp.treeSize === mySize && mySize > 0) {
      if (!bytesEqual(scp.rootHash, this.tree.root(mySize))) {
        return this.equivocation(scp, { mine: this.myCheckpointJson(mySize) });
      }
      const mine = this.checkpoints.get(mySize)?.mine;
      if (mine === undefined || mine === null)
        return { status: 409, body: { error: "stale-checkpoint" } };
      return { status: 200, body: { cosignature: cosigToJson(mine) } };
    }
    // 3. Older than my head: must match my history.
    if (scp.treeSize < mySize) {
      if (!bytesEqual(scp.rootHash, this.tree.root(scp.treeSize))) {
        return this.equivocation(scp, { mine: this.myCheckpointJson(scp.treeSize) });
      }
      return this.fail(
        409,
        "stale-checkpoint",
        "info",
        { treeSize: scp.treeSize, mySize },
        { size: mySize },
      );
    }
    // 4. Contiguous range.
    const contiguous =
      entries.length === scp.treeSize - mySize &&
      entries.every(
        (e, i) =>
          typeof e === "object" && e !== null && (e as { seq?: unknown }).seq === mySize + i,
      );
    if (!contiguous || entries.length === 0) {
      return this.fail(
        400,
        "bad-range",
        "warning",
        { mySize, treeSize: scp.treeSize, count: entries.length },
        { size: mySize },
      );
    }
    // 4b. Intermediate checkpoints (ADR-0011): each entry is judged at the time of the checkpoint
    // that first sealed it, even when this witness missed that checkpoint.
    const segments: SignedCheckpoint[] = [];
    if (history !== undefined) {
      if (!Array.isArray(history) || history.length > MAX_BATCH) {
        return { status: 400, body: { error: "bad-request", detail: "history must be an array" } };
      }
      let prev = mySize;
      for (const h of history) {
        let hcp: SignedCheckpoint;
        try {
          hcp = signedCheckpointFromJson(h);
        } catch (e) {
          return { status: 400, body: { error: "bad-request", detail: String(e) } };
        }
        if (hcp.logId !== scp.logId || hcp.treeSize <= prev || hcp.treeSize >= scp.treeSize) {
          return this.fail(
            400,
            "bad-range",
            "warning",
            { history: true, mySize },
            { size: mySize },
          );
        }
        if (!verifyCheckpointSignature(hcp, hcp.sequencerSig, this.sequencerKey)) {
          return this.fail(401, "bad-sequencer-sig", "warning", {
            checkpoint: signedCheckpointToJson(hcp),
          });
        }
        segments.push(hcp);
        prev = hcp.treeSize;
      }
    }
    // 5. Time.
    const ts = Date.parse(scp.timestamp);
    const last = this.checkpoints.get(this.latestSize);
    const lastTs = last === undefined ? Number.NEGATIVE_INFINITY : Date.parse(last.scp.timestamp);
    let monotonic = true;
    let prevTs = lastTs;
    for (const t of [...segments.map((h) => Date.parse(h.timestamp)), ts]) {
      if (t < prevTs) monotonic = false;
      prevTs = t;
    }
    // Future-dating is refused (it would open time-locks early). Past-dating is allowed so a
    // witness that was offline can catch up on checkpoints sealed while it was away; each entry's
    // own signedAt window already bounds how far back its checkpoint can be (ADR-0011).
    if (!monotonic || ts - this.clock() > this.maxSkewMs) {
      return this.fail(422, "bad-timestamp", "warning", {
        timestamp: scp.timestamp,
        witnessClock: iso(this.clock()),
      });
    }
    // 6. Leaves and root.
    const jcsTexts: string[] = [];
    for (const e of entries) {
      try {
        jcsTexts.push(
          jcs({
            seq: (e as { seq: number }).seq,
            signed: (e as { signed: unknown }).signed,
            sig: (e as { sig: unknown }).sig,
          }),
        );
      } catch (err) {
        if (!(err instanceof CanonicalizationError)) throw err;
        const seq = (e as { seq: number }).seq;
        return this.fail(
          422,
          "rule-violation",
          "critical",
          { seq, code: "bad-body" },
          { seq, code: "bad-body" },
        );
      }
    }
    const leaves = jcsTexts.map((t) => leafHash(utf8.encode(t)));
    const newTree = MerkleTree.fromLeafHashes([...this.leafHashes(), ...leaves]);
    const badSegment = segments.find((h) => !bytesEqual(newTree.root(h.treeSize), h.rootHash));
    if (badSegment !== undefined) {
      return this.fail(409, "inconsistent-tree", "critical", {
        checkpoint: signedCheckpointToJson(badSegment),
        myRoot: b64.encode(newTree.root(badSegment.treeSize)),
      });
    }
    /** The checkpoint that first seals `seq` (an intermediate one, or the new head). */
    const sealing = (seq: number): SignedCheckpoint =>
      segments.find((h) => seq < h.treeSize) ?? scp;
    if (!bytesEqual(newTree.root(), scp.rootHash)) {
      return this.fail(409, "inconsistent-tree", "critical", {
        checkpoint: signedCheckpointToJson(scp),
        myRoot: b64.encode(newTree.root()),
      });
    }
    // Genesis pin: the first entry must be exactly the configured GENESIS.
    let genesisHash: Uint8Array | null = null;
    if (mySize === 0) {
      genesisHash = sha256(utf8.encode(jcsTexts[0] ?? ""));
      if (bytesToHex(genesisHash) !== this.opts.network.genesisHash) {
        return this.fail(
          422,
          "rule-violation",
          "critical",
          { seq: 0, code: "genesis-mismatch" },
          { seq: 0, code: "genesis-mismatch" },
        );
      }
    }
    // 7 + 8. Replay through the rules on a copy; censorship guard.
    const next = structuredClone(this.state);
    const accountIndex: { accountRef: string; seq: number }[] = [];
    const sequencedVetoes: number[] = [];
    const alerts: NewAlert[] = [];
    for (const [i, e] of entries.entries()) {
      const seq = mySize + i;
      const signed = (e as { signed?: { kind?: unknown; body?: unknown } }).signed;
      const kind = signed?.kind;
      const proposalSeq = (signed?.body as { proposalSeq?: unknown } | undefined)?.proposalSeq;
      if (kind === "EXECUTE" && typeof proposalSeq === "number") {
        const veto = this.vetoes.get(proposalSeq);
        if (veto !== undefined && !veto.sequenced && !sequencedVetoes.includes(proposalSeq)) {
          return this.fail(
            422,
            "censored-veto",
            "critical",
            { seq, proposalSeq, veto: veto.entry },
            { seq, proposalSeq },
          );
        }
      }
      // Accounts are resolved against the state before the entry, as the sequencer does. Read
      // them first instead of cloning the whole state per entry (that cost grew with the log).
      const rawSigned: unknown = (e as { signed?: unknown }).signed;
      const touchedBefore =
        typeof rawSigned === "object" && rawSigned !== null
          ? accountsTouched(e as { signed: { kind: string; body: unknown } }, next)
          : [];
      const r = applyEntry(next, e, { now: sealing(seq).timestamp });
      if (!r.ok) {
        return this.fail(
          422,
          "rule-violation",
          "critical",
          { seq, code: r.code },
          { seq, code: r.code },
        );
      }
      const touched = new Set(touchedBefore);
      // A PROPOSE changes no effect or loan, so its accounts resolve the same after it.
      if (kind === "PROPOSE") for (const a of proposalAccounts(next, seq, next)) touched.add(a);
      for (const accountRef of touched) accountIndex.push({ accountRef, seq });
      if (kind === "VETO" && typeof proposalSeq === "number") sequencedVetoes.push(proposalSeq);
      if (kind === "APPROVE" && typeof proposalSeq === "number") {
        const alert = largeWithdrawalApproved(next, proposalSeq);
        if (alert !== null) alerts.push(alert);
      }
    }
    // 9. Persist, then cosign and swap in.
    const cosignedAt = iso(this.clock());
    const mine = cosignCheckpoint(scp, this.opts.witnessId, cosignedAt, this.opts.secretKey);
    const known = this.mergeCosignatures(scp, [...scp.cosignatures, mine]);
    const committed = countValidCosignatures(scp, known, this.keys) >= this.opts.network.quorum;
    const rows: EntryRow[] = jcsTexts.map((entryJcs, i) => ({
      seq: mySize + i,
      entryJcs,
      leafHash: leaves[i] ?? new Uint8Array(),
      checkpointSize: sealing(mySize + i).treeSize,
    }));
    await this.opts.store.commitBatch({
      entries: rows,
      accountIndex,
      checkpoint: {
        treeSize: scp.treeSize,
        rootHash: scp.rootHash,
        timestamp: new Date(ts),
        sequencerSig: base64urlnopad.encode(scp.sequencerSig),
        myCosignature: cosigToJson(mine),
        allCosignatures: known.map(cosigToJson),
        committed,
      },
      history: segments.map((h) => ({
        treeSize: h.treeSize,
        rootHash: h.rootHash,
        timestamp: new Date(Date.parse(h.timestamp)),
        sequencerSig: base64urlnopad.encode(h.sequencerSig),
        myCosignature: null,
        allCosignatures: [],
        committed: false,
      })),
      sequencedVetoes,
      alerts,
      genesisHash,
    });
    for (const h of segments) {
      this.checkpoints.set(h.treeSize, {
        scp: { ...h, cosignatures: [] },
        mine: null,
        committed: false,
      });
    }
    this.tree = newTree;
    this.state = next;
    this.checkpoints.set(scp.treeSize, { scp: { ...scp, cosignatures: known }, mine, committed });
    this.latestSize = scp.treeSize;
    for (const p of sequencedVetoes) {
      const v = this.vetoes.get(p);
      if (v !== undefined) v.sequenced = true;
    }
    return { status: 200, body: { cosignature: cosigToJson(mine) } };
  }

  private leafHashes(): Hash[] {
    const out: Hash[] = [];
    for (let i = 0; i < this.tree.size; i++) out.push(this.tree.leafHashAt(i));
    return out;
  }

  /** Valid cosignatures from configured witnesses, one per witness. */
  private mergeCosignatures(scp: SignedCheckpoint, candidates: Cosignature[]): Cosignature[] {
    const byWitness = new Map<string, Cosignature>();
    for (const c of candidates) {
      const key = this.keys.get(c.witnessId);
      if (key !== undefined && !byWitness.has(c.witnessId) && verifyCosignature(scp, c, key)) {
        byWitness.set(c.witnessId, c);
      }
    }
    return [...byWitness.values()].sort((a, b) => (a.witnessId < b.witnessId ? -1 : 1));
  }

  // -------------------------------------------------------------------------
  // Gossip (Spec 03 §7). Compares in memory; touches the store only when something changed.

  async observePeer(peerId: string, json: unknown): Promise<void> {
    if (peerId === this.opts.witnessId || !this.keys.has(peerId)) return;
    let scp: SignedCheckpoint;
    try {
      scp = signedCheckpointFromJson(json);
    } catch {
      return;
    }
    if (scp.logId !== this.opts.network.logId) return;
    if (!verifyCheckpointSignature(scp, scp.sequencerSig, this.sequencerKey)) return;
    const now = this.clock();
    const prev = this.peers.get(peerId);
    const changed = prev?.treeSize !== scp.treeSize || !bytesEqual(prev.rootHash, scp.rootHash);
    const head: PeerHead = {
      treeSize: scp.treeSize,
      rootHash: scp.rootHash,
      json,
      firstLagAt: prev !== undefined && !changed ? prev.firstLagAt : null,
      lagAlerted: prev !== undefined && !changed ? prev.lagAlerted : false,
    };
    this.peers.set(peerId, head);
    const mySize = this.tree.size;

    if (scp.treeSize <= mySize) {
      head.firstLagAt = null;
      if (!bytesEqual(this.tree.root(scp.treeSize), scp.rootHash)) {
        if (changed || this.status !== "DIVERGED") {
          this.status = "DIVERGED";
          await this.opts.store.setStatus("DIVERGED");
          await this.alert("EQUIVOCATION", "critical", {
            peerId,
            theirs: json,
            mine: this.myCheckpointJson(scp.treeSize),
          });
        }
      } else {
        await this.absorbCosignatures(scp);
      }
    } else {
      head.firstLagAt ??= now;
      if (!head.lagAlerted && now - head.firstLagAt >= LAG_ALERT_MS) {
        head.lagAlerted = true;
        await this.alert("LAGGING", "warning", { peerId, peerSize: scp.treeSize, mySize });
      }
    }
    if (changed) {
      await this.opts.store.upsertPeerHead({
        peerId,
        treeSize: scp.treeSize,
        rootHash: scp.rootHash,
        checkpoint: json,
        seenAt: new Date(now),
      });
    }
  }

  /**
   * The sequencer's broadcast of a checkpoint that reached quorum (Spec 03 §5 step 5). Only
   * cosignatures that verify are kept, so a lying sender cannot mark anything committed.
   */
  async receiveCommitted(json: unknown): Promise<Reply> {
    let scp: SignedCheckpoint;
    try {
      scp = signedCheckpointFromJson(json);
    } catch (e) {
      return { status: 400, body: { error: "bad-request", detail: String(e) } };
    }
    if (scp.logId !== this.opts.network.logId) return { status: 400, body: { error: "wrong-log" } };
    if (!verifyCheckpointSignature(scp, scp.sequencerSig, this.sequencerKey)) {
      return { status: 401, body: { error: "bad-sequencer-sig" } };
    }
    if (!this.checkpoints.has(scp.treeSize)) {
      return { status: 409, body: { error: "unknown-checkpoint", size: this.tree.size } };
    }
    if (!bytesEqual(this.tree.root(scp.treeSize), scp.rootHash)) {
      return this.equivocation(scp, { mine: this.myCheckpointJson(scp.treeSize) });
    }
    await this.absorbCosignatures(scp);
    return {
      status: 200,
      body: { committed: this.checkpoints.get(scp.treeSize)?.committed ?? false },
    };
  }

  /** Adds a peer's valid cosignatures to my checkpoint of the same size; may make it committed. */
  private async absorbCosignatures(peer: SignedCheckpoint): Promise<void> {
    const mine = this.checkpoints.get(peer.treeSize);
    if (mine === undefined) return;
    const merged = this.mergeCosignatures(mine.scp, [
      ...mine.scp.cosignatures,
      ...peer.cosignatures,
    ]);
    if (merged.length === mine.scp.cosignatures.length) return;
    const committed =
      countValidCosignatures(mine.scp, merged, this.keys) >= this.opts.network.quorum;
    await this.opts.store.updateCosignatures(peer.treeSize, merged.map(cosigToJson), committed);
    mine.scp = { ...mine.scp, cosignatures: merged };
    mine.committed = committed;
  }

  /** One gossip round: fetch each peer's latest checkpoint and observe it; check veto deadlines. */
  async gossipOnce(fetchCheckpoint: (url: string) => Promise<unknown>): Promise<void> {
    for (const w of this.opts.network.witnesses) {
      if (w.id === this.opts.witnessId) continue;
      try {
        await this.observePeer(w.id, await fetchCheckpoint(w.url));
      } catch {
        // Peer unreachable: try again next round.
      }
    }
    await this.checkVetoDeadlines();
  }

  startGossip(intervalMs: number, fetchCheckpoint: (url: string) => Promise<unknown>): void {
    this.stopGossip();
    this.gossipTimer = setInterval(() => void this.gossipOnce(fetchCheckpoint), intervalMs);
    this.gossipTimer.unref();
  }

  stopGossip(): void {
    if (this.gossipTimer !== null) clearInterval(this.gossipTimer);
    this.gossipTimer = null;
  }

  // -------------------------------------------------------------------------
  // Vetoes (Spec 03 §8)

  private parseVetoEntry(value: unknown): { signed: SignedJson; sig: string } | null {
    if (typeof value !== "object" || value === null) return null;
    const { signed, sig } = value as { signed?: unknown; sig?: unknown };
    if (typeof sig !== "string" || !zSigned.safeParse(signed).success) return null;
    return { signed: signed as SignedJson, sig };
  }

  async submitVeto(value: unknown): Promise<Reply> {
    const entry = this.parseVetoEntry(value);
    if (entry?.signed.kind !== "VETO") return { status: 400, body: { error: "bad-request" } };
    if (entry.signed.logId !== this.opts.network.logId)
      return { status: 422, body: { error: "wrong-log" } };
    const body = entry.signed.body as { proposalSeq?: unknown };
    const proposalSeq = body.proposalSeq;
    if (typeof proposalSeq !== "number") return { status: 400, body: { error: "bad-request" } };
    const key = this.state.registry.get(entry.signed.keyId);
    if (key === undefined) return { status: 422, body: { error: "unknown-key" } };
    if (key.status !== "ACTIVE") return { status: 422, body: { error: "revoked-key" } };
    if (!verifyEntrySignature(entry.signed, entry.sig, key.publicKey)) {
      return { status: 422, body: { error: "bad-signature" } };
    }
    const now = this.clock();
    const p = this.state.proposals.get(proposalSeq);
    // The ledger can bring a veto here before its direct copy: it is recorded, so say so.
    if (p?.status === "VETOED" && p.vetoBy.includes(key.role))
      return { status: 200, body: { status: "sequenced", proposalSeq } };
    if (p === undefined || !isLive(p, now)) return { status: 422, body: { error: "not-open" } };
    if (p.vetoBy.length === 0) return { status: 422, body: { error: "not-vetoable" } };
    if (!p.vetoBy.includes(key.role)) return { status: 422, body: { error: "forbidden-role" } };
    if (now >= p.eta) return { status: 422, body: { error: "veto-window-closed" } };
    if (this.vetoes.has(proposalSeq))
      return { status: 200, body: { status: "pending", proposalSeq } };
    await this.opts.store.insertPendingVeto({
      proposalSeq,
      entryJson: entry,
      receivedAt: new Date(now),
      sequenced: false,
    });
    this.vetoes.set(proposalSeq, { entry, receivedAt: now, sequenced: false, alerted: false });
    return { status: 202, body: { status: "pending", proposalSeq } };
  }

  private async checkVetoDeadlines(): Promise<void> {
    const now = this.clock();
    for (const [proposalSeq, v] of this.vetoes) {
      if (!v.sequenced && !v.alerted && now - v.receivedAt >= VETO_SEQUENCE_DEADLINE_MS) {
        v.alerted = true;
        await this.alert("VETO_NOT_SEQUENCED", "warning", { proposalSeq, veto: v.entry });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Reads (Spec 03 §9)

  getState(): Record<string, unknown> {
    return {
      witnessId: this.opts.witnessId,
      publicKey: base64urlnopad.encode(this.publicKey),
      size: this.tree.size,
      rootHash: b64.encode(this.tree.root()),
      status: this.status,
      stateHash: stateHash(this.state),
    };
  }

  /** Latest checkpoint I cosigned, with every cosignature I know of. */
  latestCheckpoint(): {
    json: ReturnType<typeof signedCheckpointToJson>;
    committed: boolean;
  } | null {
    const c = this.checkpoints.get(this.latestSize);
    return c === undefined ? null : { json: signedCheckpointToJson(c.scp), committed: c.committed };
  }

  latestCommitted(): SignedCheckpoint | null {
    let best: StoredCheckpoint | undefined;
    for (const c of this.checkpoints.values()) {
      if (c.committed && (best === undefined || c.scp.treeSize > best.scp.treeSize)) best = c;
    }
    return best?.scp ?? null;
  }

  inclusionProof(seq: number, size: number): Hash[] | null {
    if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(size)) return null;
    if (size < 1 || size > this.tree.size || seq < 0 || seq >= size) return null;
    return this.tree.inclusionProof(seq, size);
  }

  consistencyProof(first: number, second: number): Hash[] | null {
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second)) return null;
    if (first < 1 || first > second || second > this.tree.size) return null;
    return this.tree.consistencyProof(first, second);
  }

  get rules(): State {
    return this.state;
  }

  get store(): Store {
    return this.opts.store;
  }
}
