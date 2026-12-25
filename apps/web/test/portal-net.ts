/**
 * An in-memory Saakshi log for portal tests: real Merkle tree, real Ed25519 signatures by a
 * sequencer and three witnesses, served through a scriptable `fetchJson`, so each test can
 * make one witness lie in one specific way.
 */
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad } from "@scure/base";
import { entryLeafData, signEntry, type Entry, type SignedJson } from "@saakshi/shared";
import {
  b64,
  cosignCheckpoint,
  leafHash,
  MerkleTree,
  signCheckpoint,
  signedCheckpointToJson,
  type SignedCheckpoint,
} from "@saakshi/tlog";
import { FetchError, type FetchJson, type PortalConfig } from "../src/portal/verify.ts";

export const LOG = "saakshi-portal-test";
export const WITNESS_IDS = ["regulator", "auditor", "federation"] as const;
const key = (label: string) => sha256(new TextEncoder().encode(`portal-test:${label}`));
const SEQ_SK = key("sequencer");
const W_SK = Object.fromEntries(WITNESS_IDS.map((id) => [id, key(id)])) as Record<
  string,
  Uint8Array
>;
const STAFF_SK = key("staff");
export const T0 = Date.parse("2026-12-24T04:00:00.000Z");
export const iso = (ms: number) => new Date(ms).toISOString();
export const HASH = "ab".repeat(32);
const ref = (name: string) => base64urlnopad.encode(sha256(new TextEncoder().encode(name)));

let intent = 0;
function nextIntent(): string {
  intent += 1;
  return `01J${String(intent).padStart(23, "0")}`;
}

export function config(over: Partial<PortalConfig> = {}): PortalConfig {
  return {
    logId: LOG,
    sequencerPublicKey: base64urlnopad.encode(ed25519.getPublicKey(SEQ_SK)),
    quorum: 2,
    witnesses: WITNESS_IDS.map((id) => ({
      id,
      publicKey: base64urlnopad.encode(ed25519.getPublicKey(W_SK[id] ?? new Uint8Array())),
      url: `/w/${id}`,
    })),
    self: "regulator",
    proposalTtlSec: 604_800,
    ...over,
  };
}

export class PortalNet {
  readonly entries: Entry[] = [];
  readonly tree = new MerkleTree();
  readonly index = new Map<string, number[]>();
  nowMs = T0;

  append(kind: SignedJson["kind"], body: unknown, touches: string[]): number {
    const seq = this.entries.length;
    const signed: SignedJson = {
      v: 1,
      logId: LOG,
      intentId: nextIntent(),
      kind,
      keyId: "k_teller1",
      signedAt: iso(this.nowMs),
      body,
    } as SignedJson;
    const entry = signEntry(seq, signed, STAFF_SK);
    this.entries.push(entry);
    this.tree.append(leafHash(entryLeafData(entry)));
    for (const r of touches) this.index.set(r, [...(this.index.get(r) ?? []), seq]);
    this.nowMs += 1000;
    return seq;
  }

  /** Opens an account (propose, approve, execute) and returns its reference. */
  open(name: string): string {
    const r = ref(name);
    const p = this.append(
      "PROPOSE",
      { action: { type: "ACCOUNT_OPEN", accountRef: r, kycDocHash: HASH } },
      [r],
    );
    this.append("APPROVE", { proposalSeq: p }, [r]);
    this.append("EXECUTE", { proposalSeq: p }, [r]);
    return r;
  }

  deposit(r: string, paisa: bigint): number {
    return this.append(
      "DEPOSIT",
      { accountRef: r, amountPaisa: paisa.toString(), channel: "COUNTER" },
      [r],
    );
  }

  checkpoint(size = this.tree.size, cosigners: readonly string[] = WITNESS_IDS): SignedCheckpoint {
    const cp = {
      logId: LOG,
      treeSize: size,
      rootHash: this.tree.root(size),
      timestamp: iso(T0 + size * 1000),
    };
    return {
      ...cp,
      sequencerSig: signCheckpoint(cp, SEQ_SK),
      cosignatures: cosigners.map((id) =>
        cosignCheckpoint(cp, id, cp.timestamp, W_SK[id] ?? new Uint8Array()),
      ),
    };
  }

  /** The witness account reply for `ref` against a checkpoint of `size`. */
  account(r: string, size = this.tree.size) {
    const seqs = (this.index.get(r) ?? []).filter((s) => s < size);
    const all = new Set(seqs);
    for (const s of seqs) {
      const p = (this.entries[s]?.signed.body as { proposalSeq?: unknown }).proposalSeq;
      if (typeof p === "number") all.add(p);
    }
    return {
      accountRef: r,
      checkpoint: signedCheckpointToJson(this.checkpoint(size)),
      entries: [...all]
        .sort((a, b) => a - b)
        .map((s) => ({
          entry: this.entries[s],
          proof: this.tree.inclusionProof(s, size).map((h) => b64.encode(h)),
        })),
    };
  }
}

export type Handler = (path: string) => unknown;

/**
 * Serves `/w/<id>/v1/...` for every witness from the model. `override[id]` may replace any
 * answer (return `undefined` to fall through); `down` lists witnesses that do not answer.
 */
export function serve(
  net: PortalNet,
  opts: {
    sizes?: Partial<Record<string, number>>;
    override?: Record<string, Handler>;
    down?: string[];
  } = {},
): { fetchJson: FetchJson; calls: string[] } {
  const calls: string[] = [];
  const fetchJson: FetchJson = async (url) => {
    calls.push(url);
    const u = new URL(url);
    const m = /^\/w\/([a-z]+)(\/v1\/.*)$/.exec(u.pathname);
    if (m === null) throw new FetchError("not found", 404);
    const [, id = "", path = ""] = m;
    if (opts.down?.includes(id)) throw new FetchError("connection refused");
    const full = `${path}${u.search}`;
    const custom = opts.override?.[id]?.(full);
    if (custom !== undefined) return structuredClone(custom);
    const size = opts.sizes?.[id] ?? net.tree.size;
    if (path === "/v1/checkpoint") return signedCheckpointToJson(net.checkpoint(size));
    if (path.startsWith("/v1/accounts/")) {
      return net.account(decodeURIComponent(path.slice("/v1/accounts/".length)), size);
    }
    if (path === "/v1/proofs/consistency") {
      const first = Number(u.searchParams.get("first"));
      const second = Number(u.searchParams.get("second"));
      return {
        first,
        second,
        proof: net.tree.consistencyProof(first, second).map((h) => b64.encode(h)),
      };
    }
    throw new FetchError("not found", 404);
  };
  return { fetchJson, calls };
}

export const BASE = "http://portal.test/w/regulator/portal/";
