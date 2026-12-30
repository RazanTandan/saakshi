/**
 * The sequencer (Spec 03 §5, ADR-0011). It orders signed entries into the log, signs
 * checkpoints, collects witness cosignatures and tracks what is committed.
 *
 * The log in memory has three parts:
 *   [0, committedSize)         committed: covered by a checkpoint with >= quorum cosignatures
 *   [committedSize, sealedSize) sealed: covered by a signed checkpoint, awaiting quorum
 *   [sealedSize, size)          unsealed: accepted, waiting for the next checkpoint
 * Every entry is judged at the timestamp of the checkpoint that sealed it, by the sequencer
 * and by every witness (intermediate checkpoints travel as `history`).
 */
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import { witnessKeys, type NetworkConfig } from "@saakshi/config";
import {
  accountsTouched,
  applyEntry,
  initialState,
  proposalAccounts,
  type ApplyResult,
  type State,
} from "@saakshi/rules";
import { entryLeafData, type Entry } from "@saakshi/shared";
import {
  b64,
  bytesEqual,
  countValidCosignatures,
  isCommitted,
  leafHash,
  MerkleTree,
  signCheckpoint,
  type Cosignature,
  type Hash,
  type SignedCheckpoint,
  signedCheckpointToJson,
  utf8,
  verifyCosignature,
} from "@saakshi/tlog";
import type { LogRow, Rejection, SequencerStore } from "./store.ts";
import type { WitnessClient } from "./witness-client.ts";

export interface SequencerOptions {
  network: NetworkConfig;
  secretKey: Uint8Array;
  store: SequencerStore;
  witnesses: WitnessClient[];
  /** The GENESIS entry, appended when the log is empty. Must hash to network.genesisHash. */
  genesis?: Entry;
  clock?: () => number;
  /** Seal early when this many entries are waiting (Spec 03 §5: 50). */
  maxBatch?: number;
  /** Witnesses accept at most this many entries per request (witness MAX_BATCH). */
  maxEntriesPerRequest?: number;
  maxBackoffMs?: number;
}

export interface Reply {
  status: number;
  body: Record<string, unknown>;
}

export type SequencerEvent =
  | { type: "intent.committed"; intentId: string; seq: number; treeSize: number }
  | { type: "intent.rejected"; intentId: string; code: string }
  | { type: "witness.status"; witnessId: string; status: string }
  | { type: "proposal.updated"; proposalSeq: number };

export class SequencerStartupError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "SequencerStartupError";
  }
}

interface Sealed {
  scp: SignedCheckpoint;
  cosigs: Map<string, Cosignature>;
  committed: boolean;
}

interface Peer {
  client: WitnessClient;
  /** The witness's log size as last reported (null = unknown, ask). */
  size: number | null;
  status: "UNKNOWN" | "OK" | "UNREACHABLE" | "DIVERGED" | "KEY_MISMATCH" | "REJECTING";
  backoffMs: number;
  nextAttemptAt: number;
  lastError: unknown;
}

const EXPLICIT_REJECTIONS = new Set(["rule-violation", "censored-veto", "inconsistent-tree"]);
const iso = (ms: number): string => new Date(ms).toISOString();

function cosigFromJson(v: unknown): Cosignature | null {
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o["witnessId"] !== "string" || typeof o["cosignedAt"] !== "string") return null;
  if (typeof o["sig"] !== "string") return null;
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

const cosigToJson = (c: Cosignature) => ({
  witnessId: c.witnessId,
  cosignedAt: c.cosignedAt,
  sig: base64urlnopad.encode(c.sig),
});

function field(body: unknown, key: string): unknown {
  return typeof body === "object" && body !== null
    ? (body as Record<string, unknown>)[key]
    : undefined;
}

function logRow(e: Entry, leaf: Hash, text: string): LogRow {
  const accountRef = field(e.signed.body, "accountRef");
  const proposalSeq = field(e.signed.body, "proposalSeq");
  return {
    seq: e.seq,
    entryJcs: text,
    leafHash: leaf,
    kind: e.signed.kind,
    intentId: e.signed.intentId,
    keyId: e.signed.keyId,
    accountRef: typeof accountRef === "string" ? accountRef : null,
    proposalSeq: typeof proposalSeq === "number" ? proposalSeq : null,
  };
}

export class Sequencer {
  private readonly opts: SequencerOptions;
  private readonly keys: Map<string, Uint8Array>;
  private readonly clock: () => number;
  private readonly maxBatch: number;
  private readonly maxPerRequest: number;
  private readonly maxBackoffMs: number;

  private entries: Entry[] = [];
  private tree = new MerkleTree();
  private sealedState: State;
  private pendingState: State;
  private committedSize = 0;
  private sealedSize = 0;
  private readonly sealed = new Map<number, Sealed>();
  private readonly intentSeq = new Map<string, number>();
  /** accountRef -> seqs (ascending) of entries that touch it, for account views. */
  private readonly accountIndex = new Map<string, number[]>();
  private readonly peers: Peer[];
  private rejections = new Map<string, { size: number; seq: number | null; code: string }>();
  private readOnlyReason: string | null = null;
  private readonly listeners = new Set<(e: SequencerEvent) => void>();
  private lock: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking: Promise<void> | null = null;

  private constructor(opts: SequencerOptions) {
    this.opts = opts;
    this.keys = witnessKeys(opts.network);
    this.clock = opts.clock ?? Date.now;
    this.maxBatch = opts.maxBatch ?? 50;
    this.maxPerRequest = opts.maxEntriesPerRequest ?? 500;
    this.maxBackoffMs = opts.maxBackoffMs ?? 30_000;
    this.sealedState = initialState(opts.network.logId);
    this.pendingState = initialState(opts.network.logId);
    this.peers = opts.witnesses.map((client) => ({
      client,
      size: null,
      status: "UNKNOWN",
      backoffMs: 1000,
      nextAttemptAt: 0,
      lastError: null,
    }));
  }

  // -------------------------------------------------------------------------
  // Startup (Spec 03 §11)

  static async open(opts: SequencerOptions): Promise<Sequencer> {
    const s = new Sequencer(opts);
    const meta = await opts.store.loadMeta();
    if (meta === null) await opts.store.insertMeta(opts.network.logId);
    else if (meta.logId !== opts.network.logId) {
      throw new SequencerStartupError("wrong-log", `database holds log ${meta.logId}`);
    }
    s.committedSize = meta?.committedSize ?? 0;
    await s.loadAndReplay();
    if (s.entries.length === 0) {
      if (opts.genesis === undefined) {
        throw new SequencerStartupError("no-genesis", "empty log and no GENESIS entry given");
      }
      const r = await s.submit({ signed: opts.genesis.signed, sig: opts.genesis.sig });
      if (r.status !== 202) {
        throw new SequencerStartupError(
          "bad-genesis",
          `GENESIS rejected: ${JSON.stringify(r.body)}`,
        );
      }
    }
    await s.checkWitnessKeys();
    return s;
  }

  private async loadAndReplay(): Promise<void> {
    const rows = await this.opts.store.loadLog();
    const cps = await this.opts.store.loadCheckpoints();
    const leaves: Hash[] = [];
    rows.forEach((row, i) => {
      if (row.seq !== i) throw new SequencerStartupError("corrupt-log", `gap at seq ${String(i)}`);
      const data = utf8.encode(row.entryJcs);
      if (!bytesEqual(leafHash(data), row.leafHash)) {
        throw new SequencerStartupError("corrupt-log", `leaf hash mismatch at seq ${String(i)}`);
      }
      if (i === 0 && bytesToHex(sha256(data)) !== this.opts.network.genesisHash) {
        throw new SequencerStartupError(
          "genesis-mismatch",
          "stored GENESIS does not match network config",
        );
      }
      leaves.push(row.leafHash);
      const entry = JSON.parse(row.entryJcs) as Entry;
      this.entries.push(entry);
      this.intentSeq.set(entry.signed.intentId, row.seq);
    });
    this.tree = MerkleTree.fromLeafHashes(leaves);
    for (const c of cps) {
      if (c.treeSize > this.tree.size || !bytesEqual(this.tree.root(c.treeSize), c.rootHash)) {
        throw new SequencerStartupError(
          "corrupt-log",
          `checkpoint ${String(c.treeSize)} does not match entries`,
        );
      }
      const cosigs = new Map<string, Cosignature>();
      for (const j of Array.isArray(c.cosignatures) ? c.cosignatures : []) {
        const cs = cosigFromJson(j);
        if (cs !== null) cosigs.set(cs.witnessId, cs);
      }
      this.sealed.set(c.treeSize, {
        scp: {
          logId: this.opts.network.logId,
          treeSize: c.treeSize,
          rootHash: c.rootHash,
          timestamp: iso(c.timestamp.getTime()),
          sequencerSig: base64urlnopad.decode(c.sequencerSig),
          cosignatures: [],
        },
        cosigs,
        committed: c.committed,
      });
      this.sealedSize = Math.max(this.sealedSize, c.treeSize);
    }
    if (this.committedSize > this.sealedSize) {
      throw new SequencerStartupError("corrupt-log", "committed_size beyond the last checkpoint");
    }
    this.sealedState = this.replaySealed(this.sealedSize, this.witnessedSize());
    // Unsealed entries are re-validated now, as at any seal.
    const tail = this.entries.slice(this.sealedSize);
    this.pendingState = structuredClone(this.sealedState);
    if (tail.length > 0) await this.resequence(this.sealedSize, tail, [], this.nowIso(), false);
  }

  /**
   * Size of the largest stored checkpoint with valid cosignatures from a quorum of the configured
   * witnesses (0 if none). Call only after every root was recomputed from the stored entries: then
   * the entries below this size are exactly those the witnesses checked, signatures included
   * (ADR-0019). The stored `committed` flag is not consulted: a database admin can set it.
   */
  private witnessedSize(): number {
    const { logId, sequencerPublicKey, quorum } = this.opts.network;
    const trust = {
      logId,
      sequencerPublicKey: base64urlnopad.decode(sequencerPublicKey),
      witnessKeys: this.keys,
      quorum,
    };
    for (const size of [...this.sealed.keys()].sort((a, b) => b - a)) {
      const s = this.sealed.get(size);
      if (s === undefined || s.cosigs.size < quorum) continue;
      if (isCommitted({ ...s.scp, cosignatures: [...s.cosigs.values()] }, trust)) return size;
    }
    return 0;
  }

  /**
   * Rebuilds the state of entries [0, size) from scratch, each at its sealing checkpoint's time.
   * Entries below `witnessed` skip the signature check; every other rule runs on every entry.
   */
  private replaySealed(size: number, witnessed: number): State {
    const state = initialState(this.opts.network.logId);
    this.accountIndex.clear();
    const sizes = [...this.sealed.keys()].sort((a, b) => a - b);
    let k = 0;
    for (let seq = 0; seq < size; seq++) {
      while ((sizes[k] ?? Infinity) <= seq) k++;
      const sealing = this.sealed.get(sizes[k] ?? -1);
      if (sealing === undefined)
        throw new SequencerStartupError("corrupt-log", `seq ${String(seq)} unsealed`);
      const r = this.applyIndexed(
        state,
        this.entries[seq] as Entry,
        sealing.scp.timestamp,
        seq < witnessed,
      );
      if (!r.ok) {
        throw new SequencerStartupError(
          "corrupt-log",
          `stored seq ${String(seq)} rejected: ${r.code}`,
        );
      }
    }
    return state;
  }

  /** Accounts an entry touches, judged against the state before it is applied. */
  private touchedBefore(state: State, e: Entry): string[] {
    return accountsTouched(e, state);
  }

  private indexAdd(seq: number, before: string[], after: State, e: Entry): void {
    const refs = new Set(before);
    if (e.signed.kind === "PROPOSE")
      for (const a of proposalAccounts(after, seq, after)) refs.add(a);
    for (const ref of refs) {
      const list = this.accountIndex.get(ref) ?? [];
      list.push(seq);
      this.accountIndex.set(ref, list);
    }
  }

  private indexTruncate(fromSeq: number): void {
    for (const [ref, list] of this.accountIndex) {
      while ((list.at(-1) ?? -1) >= fromSeq) list.pop();
      if (list.length === 0) this.accountIndex.delete(ref);
    }
  }

  private applyIndexed(
    state: State,
    e: Entry,
    now: string,
    signatureAlreadyVerified = false,
  ): ApplyResult {
    const before = this.touchedBefore(state, e);
    const r = applyEntry(state, e, { now, signatureAlreadyVerified });
    if (r.ok) this.indexAdd(e.seq, before, state, e);
    return r;
  }

  /** Spec 03 §11: if quorum is impossible with the configured keys, refuse writes. */
  private async checkWitnessKeys(): Promise<void> {
    await Promise.all(this.peers.map((p) => this.probe(p)));
    const mismatched = this.peers.filter((p) => p.status === "KEY_MISMATCH").length;
    if (this.peers.length - mismatched < this.opts.network.quorum) {
      this.readOnlyReason = "witness-config-mismatch";
    }
  }

  private async probe(p: Peer): Promise<void> {
    try {
      const st = await p.client.state();
      const configured = this.keys.get(p.client.id);
      const reported = typeof st["publicKey"] === "string" ? st["publicKey"] : "";
      if (
        configured === undefined ||
        reported !== base64urlnopad.encode(configured) ||
        st["witnessId"] !== p.client.id
      ) {
        this.setPeerStatus(p, "KEY_MISMATCH", { reported });
        return;
      }
      p.size = typeof st["size"] === "number" ? st["size"] : null;
      this.setPeerStatus(p, st["status"] === "DIVERGED" ? "DIVERGED" : "OK", null);
    } catch (err) {
      this.setPeerStatus(p, "UNREACHABLE", { message: String(err) });
    }
  }

  // -------------------------------------------------------------------------
  // Public state

  get size(): number {
    return this.entries.length;
  }

  get committed(): number {
    return this.committedSize;
  }

  get readOnly(): string | null {
    return this.readOnlyReason;
  }

  /** The pending state (committed + uncommitted), as staff see it. */
  get state(): State {
    return this.pendingState;
  }

  entry(seq: number): Entry | undefined {
    return this.entries[seq];
  }

  /** Seqs of entries touching an account (committed and pending), ascending. */
  accountSeqs(accountRef: string): number[] {
    return [...(this.accountIndex.get(accountRef) ?? [])];
  }

  entryRange(from: number, limit: number): Entry[] {
    return this.entries.slice(from, from + limit);
  }

  seqOf(intentId: string): number | undefined {
    return this.intentSeq.get(intentId);
  }

  witnessStatus(): { id: string; status: string; size: number | null; lastError: unknown }[] {
    return this.peers.map((p) => ({
      id: p.client.id,
      status: p.status,
      size: p.size,
      lastError: p.lastError,
    }));
  }

  latestCommitted(): SignedCheckpoint | null {
    const c = this.sealed.get(this.committedSize);
    return c?.committed === true ? this.withCosigs(c) : null;
  }

  inclusionProof(seq: number, size: number): Hash[] | null {
    if (!Number.isSafeInteger(seq) || !Number.isSafeInteger(size)) return null;
    if (size < 1 || size > this.tree.size || seq < 0 || seq >= size) return null;
    return this.tree.inclusionProof(seq, size);
  }

  consistencyProof(first: number, second: number): Hash[] | null {
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(second)) return null;
    if (first < 1 || first > second || second > this.committedSize) return null;
    return this.tree.consistencyProof(first, second);
  }

  /** Spec 05 GET /intents/:id: status, and once committed the checkpoint and inclusion proof. */
  async lookupIntent(intentId: string): Promise<Record<string, unknown> | null> {
    const seq = this.intentSeq.get(intentId);
    if (seq === undefined) {
      const row = await this.opts.store.getIntent(intentId);
      if (row?.status !== "rejected") return null;
      return {
        intentId,
        status: "rejected",
        rejectCode: row.rejectCode,
        rejectDetail: row.rejectDetail,
      };
    }
    const cp = this.latestCommitted();
    if (cp === null || seq >= cp.treeSize) return { intentId, status: "pending", seq };
    return {
      intentId,
      status: "committed",
      seq,
      committedCheckpoint: signedCheckpointToJson(cp),
      inclusionProof: (this.inclusionProof(seq, cp.treeSize) ?? []).map((h) => b64.encode(h)),
    };
  }

  /** True when fewer than quorum witnesses are currently answering. */
  get quorumUnavailable(): boolean {
    return this.peers.filter((p) => p.status === "OK").length < this.opts.network.quorum;
  }

  on(listener: (e: SequencerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(e: SequencerEvent): void {
    for (const l of this.listeners) l(e);
  }

  private withCosigs(c: Sealed): SignedCheckpoint {
    return {
      ...c.scp,
      cosignatures: [...c.cosigs.values()].sort((a, b) => (a.witnessId < b.witnessId ? -1 : 1)),
    };
  }

  private nowIso(): string {
    const last = this.sealed.get(this.sealedSize);
    const lastMs = last === undefined ? Number.NEGATIVE_INFINITY : Date.parse(last.scp.timestamp);
    return iso(Math.max(this.clock(), lastMs));
  }

  /** Serializes all mutations of the log. */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.lock.then(fn, fn);
    this.lock = run.catch(() => undefined);
    return run;
  }

  // -------------------------------------------------------------------------
  // Intake (Spec 03 §5 steps 1-3)

  submit(value: unknown, opts: { dryRun?: boolean } = {}): Promise<Reply> {
    return this.exclusive(() => this.submitLocked(value, opts.dryRun === true));
  }

  private async submitLocked(value: unknown, dryRun: boolean): Promise<Reply> {
    if (this.readOnlyReason !== null) {
      return { status: 503, body: { code: "read-only-mode", detail: this.readOnlyReason } };
    }
    const { signed, sig } = (typeof value === "object" && value !== null ? value : {}) as {
      signed?: unknown;
      sig?: unknown;
    };
    const intentId = field(signed, "intentId");
    if (
      typeof signed !== "object" ||
      signed === null ||
      typeof sig !== "string" ||
      typeof intentId !== "string"
    ) {
      return { status: 400, body: { code: "validation", detail: "expected {signed, sig}" } };
    }
    // Idempotency: a known intent reports its status instead of being applied twice.
    const known = this.intentSeq.get(intentId);
    if (known !== undefined) {
      const status = known < this.committedSize ? "committed" : "pending";
      return { status: 200, body: { intentId, status, seq: known } };
    }
    const prior = dryRun ? null : await this.opts.store.getIntent(intentId);
    if (prior?.status === "rejected") {
      return { status: 200, body: { intentId, status: "rejected", rejectCode: prior.rejectCode } };
    }
    const entry = { seq: this.entries.length, signed, sig } as Entry;
    const now = this.nowIso();
    if (dryRun) {
      const r = applyEntry(structuredClone(this.pendingState), entry, { now });
      return r.ok
        ? { status: 200, body: { intentId, status: "valid" } }
        : { status: 422, body: { code: r.code, intentId } };
    }
    const touched = this.touchedBefore(this.pendingState, entry);
    const r = applyEntry(this.pendingState, entry, { now });
    if (!r.ok) return { status: 422, body: { code: r.code, intentId } };
    const data = entryLeafData(entry);
    const leaf = leafHash(data);
    try {
      await this.opts.store.appendEntry(logRow(entry, leaf, new TextDecoder().decode(data)));
    } catch (err) {
      // The state already took the entry: rebuild it without.
      this.pendingState = this.replayFrom(this.sealedState, this.entries.slice(this.sealedSize));
      throw err;
    }
    this.entries.push(entry);
    this.tree.append(leaf);
    this.intentSeq.set(intentId, entry.seq);
    this.indexAdd(entry.seq, touched, this.pendingState, entry);
    const proposalSeq =
      entry.signed.kind === "PROPOSE" ? entry.seq : field(entry.signed.body, "proposalSeq");
    if (typeof proposalSeq === "number") this.emit({ type: "proposal.updated", proposalSeq });
    if (this.entries.length - this.sealedSize >= this.maxBatch) void this.tick();
    return { status: 202, body: { intentId, status: "pending", seq: entry.seq } };
  }

  private replayFrom(base: State, tail: Entry[]): State {
    const state = structuredClone(base);
    const now = this.nowIso();
    for (const e of tail) applyEntry(state, e, { now });
    return state;
  }

  /**
   * Re-validates `tail` on top of the entries before `fromSeq`, renumbers what passes from
   * `fromSeq`, rejects the rest and persists the new tail. `base` state = state at fromSeq.
   */
  private async resequence(
    fromSeq: number,
    tail: Entry[],
    extraRejections: Rejection[],
    now: string,
    alwaysPersist: boolean,
  ): Promise<State> {
    const state = structuredClone(this.sealedState);
    this.indexTruncate(fromSeq);
    const kept: Entry[] = [];
    const rejected = [...extraRejections];
    for (const e of tail) {
      const cand: Entry = { seq: fromSeq + kept.length, signed: e.signed, sig: e.sig };
      const r = this.applyIndexed(state, cand, now);
      if (r.ok) kept.push(cand);
      else
        rejected.push({
          intentId: e.signed.intentId,
          keyId: e.signed.keyId,
          code: r.code,
          detail: { stage: "seal" },
        });
    }
    const changed = rejected.length > 0 || kept.some((e, i) => e.seq !== tail[i]?.seq);
    if (changed || alwaysPersist) {
      const texts = kept.map((e) => new TextDecoder().decode(entryLeafData(e)));
      const leaves = texts.map((t) => leafHash(utf8.encode(t)));
      await this.opts.store.replaceTail(
        fromSeq,
        kept.map((e, i) => logRow(e, leaves[i] ?? new Uint8Array(), texts[i] ?? "")),
        rejected,
      );
      for (const e of this.entries.slice(fromSeq)) this.intentSeq.delete(e.signed.intentId);
      this.entries = [...this.entries.slice(0, fromSeq), ...kept];
      for (const e of kept) this.intentSeq.set(e.signed.intentId, e.seq);
      const allLeaves: Hash[] = [];
      for (let i = 0; i < fromSeq; i++) allLeaves.push(this.tree.leafHashAt(i));
      this.tree = MerkleTree.fromLeafHashes([...allLeaves, ...leaves]);
      for (const size of [...this.sealed.keys()]) {
        if (size > fromSeq && this.sealed.get(size)?.committed !== true) this.sealed.delete(size);
      }
      for (const r of rejected)
        this.emit({ type: "intent.rejected", intentId: r.intentId, code: r.code });
    }
    this.pendingState = state;
    return state;
  }

  // -------------------------------------------------------------------------
  // Batching and replication (Spec 03 §5 steps 4-7)

  /** One round: seal waiting entries, send to witnesses, commit on quorum. Never runs twice at once. */
  tick(): Promise<void> {
    this.ticking ??= (async () => {
      try {
        await this.exclusive(() => this.seal());
        await this.replicate();
      } finally {
        this.ticking = null;
      }
    })();
    return this.ticking;
  }

  start(intervalMs = 2000): void {
    this.stop();
    this.timer = setInterval(() => void this.tick().catch(() => undefined), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  private async seal(): Promise<void> {
    if (this.entries.length === this.sealedSize) return;
    const now = this.nowIso();
    const state = await this.resequence(
      this.sealedSize,
      this.entries.slice(this.sealedSize),
      [],
      now,
      false,
    );
    if (this.entries.length === this.sealedSize) return;
    const cp = {
      logId: this.opts.network.logId,
      treeSize: this.entries.length,
      rootHash: this.tree.root(),
      timestamp: now,
    };
    const sequencerSig = signCheckpoint(cp, this.opts.secretKey);
    await this.opts.store.insertCheckpoint({
      treeSize: cp.treeSize,
      rootHash: cp.rootHash,
      timestamp: new Date(Date.parse(now)),
      sequencerSig: base64urlnopad.encode(sequencerSig),
      cosignatures: [],
      committed: false,
    });
    this.sealed.set(cp.treeSize, {
      scp: { ...cp, sequencerSig, cosignatures: [] },
      cosigs: new Map(),
      committed: false,
    });
    this.sealedSize = cp.treeSize;
    this.sealedState = state;
    this.pendingState = structuredClone(state);
  }

  private async replicate(): Promise<void> {
    const head = this.sealed.get(this.sealedSize);
    if (head === undefined) return;
    const lagging = this.peers.filter((p) => this.lacksHead(p, head));
    if (lagging.length === 0) return; // idle: no work, no queries
    const before = head.cosigs.size;
    await Promise.all(lagging.map((p) => this.replicateTo(p, head)));
    if (head.cosigs.size !== before) {
      await this.opts.store.updateCosignatures(
        head.scp.treeSize,
        [...head.cosigs.values()].map(cosigToJson),
      );
    }
    if (head.committed) return;
    const valid = countValidCosignatures(head.scp, [...head.cosigs.values()], this.keys);
    if (valid >= this.opts.network.quorum) {
      await this.exclusive(() => this.commit(head));
      return;
    }
    const against = [...this.rejections.entries()].filter(([, r]) => r.size === head.scp.treeSize);
    if (against.length >= 2) await this.exclusive(() => this.incident(head, against));
  }

  /**
   * A witness needs the head unless it has cosigned it and is not known to be behind it. A stored
   * cosignature is not enough: a witness whose database was reset (DIVERGED recovery, or an
   * in-memory witness after a restart) reports a smaller size and is caught up again.
   */
  private lacksHead(p: Peer, head: Sealed): boolean {
    return !head.cosigs.has(p.client.id) || (p.size !== null && p.size < head.scp.treeSize);
  }

  private batchFor(from: number, head: Sealed): Record<string, unknown> | null {
    let target = head;
    if (head.scp.treeSize - from > this.maxPerRequest) {
      // Too far behind for one request: catch up to an older checkpoint first.
      const fits = [...this.sealed.values()]
        .filter((c) => c.scp.treeSize > from && c.scp.treeSize - from <= this.maxPerRequest)
        .sort((a, b) => b.scp.treeSize - a.scp.treeSize)[0];
      if (fits === undefined) return null;
      target = fits;
    }
    const history = [...this.sealed.values()]
      .filter((c) => c.scp.treeSize > from && c.scp.treeSize < target.scp.treeSize)
      .sort((a, b) => a.scp.treeSize - b.scp.treeSize)
      .map((c) => signedCheckpointToJson({ ...c.scp, cosignatures: [] }));
    return {
      checkpoint: signedCheckpointToJson(this.withCosigs(target)),
      entries: this.entries.slice(from, target.scp.treeSize),
      history,
    };
  }

  private async replicateTo(p: Peer, head: Sealed): Promise<void> {
    const now = this.clock();
    if (now < p.nextAttemptAt || p.status === "KEY_MISMATCH") return;
    if (!this.lacksHead(p, head)) return;
    const size = await this.knownSize(p);
    if (size === null) {
      this.backoff(p);
      return;
    }
    const from = Math.min(size, head.scp.treeSize);
    const batch = this.batchFor(from, head);
    if (batch === null) {
      this.setPeerStatus(p, "UNREACHABLE", { code: "too-far-behind", size: p.size });
      this.backoff(p);
      return;
    }
    let reply;
    try {
      reply = await p.client.submit(batch);
    } catch (err) {
      this.setPeerStatus(p, "UNREACHABLE", { message: String(err) });
      this.backoff(p);
      return;
    }
    const target = (batch["checkpoint"] as { treeSize: number }).treeSize;
    const body = reply.body;
    const error = typeof body["error"] === "string" ? body["error"] : null;
    if (reply.status === 200) {
      const cs = cosigFromJson(body["cosignature"]);
      const key = this.keys.get(p.client.id);
      const sealedTarget = this.sealed.get(target);
      if (
        cs !== null &&
        key !== undefined &&
        sealedTarget !== undefined &&
        cs.witnessId === p.client.id &&
        verifyCosignature(sealedTarget.scp, cs, key)
      ) {
        sealedTarget.cosigs.set(p.client.id, cs);
        if (sealedTarget !== head)
          await this.opts.store.updateCosignatures(
            target,
            [...sealedTarget.cosigs.values()].map(cosigToJson),
          );
        p.size = target;
        p.backoffMs = 1000;
        p.nextAttemptAt = 0;
        this.rejections.delete(p.client.id);
        this.setPeerStatus(p, "OK", null);
        if (target < head.scp.treeSize) await this.replicateTo(p, head); // continue catching up
        return;
      }
      this.setPeerStatus(p, "REJECTING", { code: "bad-cosignature" });
      this.backoff(p);
      return;
    }
    if (
      (error === "bad-range" || error === "stale-checkpoint") &&
      typeof body["size"] === "number"
    ) {
      p.size = body["size"];
      return;
    }
    if (error === "equivocation") {
      this.setPeerStatus(p, "DIVERGED", body);
      this.backoff(p);
      return;
    }
    if (error !== null && EXPLICIT_REJECTIONS.has(error)) {
      const seq = typeof body["seq"] === "number" ? body["seq"] : null;
      const code =
        error === "rule-violation" && typeof body["code"] === "string" ? body["code"] : error;
      this.rejections.set(p.client.id, { size: target, seq, code });
      this.setPeerStatus(p, "REJECTING", body);
      this.backoff(p);
      return;
    }
    this.setPeerStatus(p, "UNREACHABLE", { status: reply.status, body });
    this.backoff(p);
  }

  private async knownSize(p: Peer): Promise<number | null> {
    if (p.size === null) await this.probe(p);
    return p.size;
  }

  private backoff(p: Peer): void {
    p.nextAttemptAt = this.clock() + p.backoffMs;
    p.backoffMs = Math.min(p.backoffMs * 2, this.maxBackoffMs);
  }

  private setPeerStatus(p: Peer, status: Peer["status"], lastError: unknown): void {
    const changed = p.status !== status;
    p.status = status;
    p.lastError = lastError;
    if (changed) {
      this.emit({ type: "witness.status", witnessId: p.client.id, status });
      void this.opts.store
        .upsertWitnessStatus({
          witnessId: p.client.id,
          lastSize: p.size,
          lastSeen: status === "OK" ? new Date(this.clock()) : null,
          status,
          lastError: lastError ?? null,
        })
        .catch(() => undefined);
    }
  }

  private async commit(head: Sealed): Promise<void> {
    if (head.committed) return;
    const size = head.scp.treeSize;
    await this.opts.store.commit(size, [...head.cosigs.values()].map(cosigToJson));
    head.committed = true;
    const from = this.committedSize;
    this.committedSize = size;
    this.rejections.clear();
    for (let seq = from; seq < size; seq++) {
      const e = this.entries[seq];
      if (e !== undefined)
        this.emit({ type: "intent.committed", intentId: e.signed.intentId, seq, treeSize: size });
    }
    const full = signedCheckpointToJson(this.withCosigs(head));
    await Promise.allSettled(this.peers.map((p) => p.client.committed(full)));
  }

  /**
   * >= 2 witnesses explicitly rejected the head (Spec 03 §5 step 7). Drop the offending entry,
   * truncate to the committed size and re-sequence everything else.
   */
  private async incident(
    head: Sealed,
    against: [string, { size: number; seq: number | null; code: string }][],
  ): Promise<void> {
    if (head.committed || this.sealed.get(this.sealedSize) !== head) return;
    const seqs = against
      .map(([, r]) => r.seq)
      .filter((s): s is number => s !== null && s >= this.committedSize);
    const offending = seqs.length > 0 ? Math.min(...seqs) : null;
    const bad = offending === null ? undefined : this.entries[offending];
    if (bad === undefined) {
      // Witnesses disagree with our tree itself: an operator must look (runbook).
      this.readOnlyReason = `witness-rejection:${against.map(([, r]) => r.code).join(",")}`;
      return;
    }
    const code = against.find(([, r]) => r.seq === offending)?.[1].code ?? "rule-violation";
    const tail = this.entries.slice(this.committedSize).filter((e) => e !== bad);
    const rejection: Rejection = {
      intentId: bad.signed.intentId,
      keyId: bad.signed.keyId,
      code,
      detail: { stage: "witness", witnesses: against.map(([id]) => id) },
    };
    this.sealedSize = this.committedSize;
    // This process already verified every committed entry, at boot or when it was submitted.
    this.sealedState = this.replaySealed(this.committedSize, this.committedSize);
    await this.resequence(this.committedSize, tail, [rejection], this.nowIso(), true);
    this.rejections.clear();
    for (const p of this.peers) {
      if (p.size !== null && p.size > this.committedSize) p.size = null;
      p.nextAttemptAt = 0;
    }
  }

  // -------------------------------------------------------------------------

  async health(): Promise<Record<string, unknown>> {
    let db = true;
    try {
      await this.opts.store.ping();
    } catch {
      db = false;
    }
    return {
      db,
      mode: this.readOnlyReason === null ? "normal" : "read-only",
      readOnlyReason: this.readOnlyReason,
      size: this.size,
      committedSize: this.committedSize,
      pending: this.size - this.committedSize,
      witnesses: this.witnessStatus(),
      rssBytes: process.memoryUsage.rss(),
    };
  }
}
