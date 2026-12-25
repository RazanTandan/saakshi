/** Test harness: deterministic keys, a genesis builder and a small ledger driver. */
import { expect } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { base64urlnopad } from "@scure/base";
import {
  DEFAULT_POLICY,
  signEntry,
  type Entry,
  type EntryKind,
  type JsonValue,
  type OrgId,
  type PolicyJson,
  type Role,
  type SignedJson,
} from "@saakshi/shared";
import {
  accountsTouched,
  applyEntry,
  initialState,
  proposalAccounts,
  stateHash,
  type ApplyResult,
  type State,
} from "../src/index.ts";

export const LOG_ID = "saakshi-test";
export const T0_MS = Date.parse("2026-12-23T10:00:00.000Z");
export const iso = (ms: number): string => new Date(ms).toISOString();

const enc = new TextEncoder();

export interface Person {
  keyId: string;
  personId: string;
  role: Role;
  orgId: OrgId;
  branchId?: string;
  sk: Uint8Array;
  pk: Uint8Array;
}

export function person(
  name: string,
  role: Role,
  orgId: OrgId,
  branchId?: string,
  keyId = `k_${name}`,
): Person {
  const sk = sha256(enc.encode(`test-key:${keyId}`));
  const p: Person = { keyId, personId: name, role, orgId, sk, pk: ed25519.getPublicKey(sk) };
  if (branchId !== undefined) p.branchId = branchId;
  return p;
}

export const P = {
  govReg: person("gov_reg", "GOVERNOR", "REGULATOR"),
  govAud: person("gov_aud", "GOVERNOR", "AUDITOR"),
  govFed: person("gov_fed", "GOVERNOR", "FEDERATION"),
  teller1: person("teller1", "TELLER", "COOP", "ktm"),
  teller2: person("teller2", "TELLER", "COOP", "pkr"),
  manager1: person("manager1", "MANAGER", "COOP", "ktm"),
  manager2: person("manager2", "MANAGER", "COOP", "pkr"),
  board1: person("board1", "BOARD", "COOP"),
  board2: person("board2", "BOARD", "COOP"),
  board3: person("board3", "BOARD", "COOP"),
  auditor1: person("auditor1", "AUDITOR", "AUDITOR"),
  regulator1: person("regulator1", "REGULATOR", "REGULATOR"),
} as const;

export type PersonName = keyof typeof P;

export function keySpec(p: Person): Record<string, JsonValue> {
  const spec: Record<string, JsonValue> = {
    keyId: p.keyId,
    publicKey: base64urlnopad.encode(p.pk),
    role: p.role,
    personId: p.personId,
    orgId: p.orgId,
  };
  if (p.branchId !== undefined) spec["branchId"] = p.branchId;
  return spec;
}

export const acct = (name: string): string =>
  base64urlnopad.encode(sha256(enc.encode(`account:${name}`)));

export const HASH = "ab".repeat(32);

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** Deterministic ULID-shaped id from a counter. */
export function ulid(n: number, prefix = 0): string {
  let out = "";
  let v = n;
  for (let i = 0; i < 20; i++) {
    out = (CROCKFORD[v % 32] ?? "0") + out;
    v = Math.floor(v / 32);
  }
  return `01${CROCKFORD[prefix % 32] ?? "0"}JH8${out}`.slice(0, 26);
}

export const npr = (rupees: number): string => (BigInt(rupees) * 100n).toString();

export function genesisBody(
  policy: unknown = DEFAULT_POLICY,
  keys: Person[] = Object.values(P),
): Record<string, JsonValue> {
  return {
    logId: LOG_ID,
    policy: policy as JsonValue,
    initialKeys: keys.map(keySpec),
    witnesses: [
      { id: "regulator", publicKey: base64urlnopad.encode(P.govReg.pk) },
      { id: "auditor", publicKey: base64urlnopad.encode(P.govAud.pk) },
    ],
  };
}

export interface SignOptions {
  seq?: number;
  intentId?: string;
  signedAt?: string;
  logId?: string;
  keyId?: string;
}

export class Ledger {
  readonly state: State = initialState(LOG_ID);
  nowMs = T0_MS;
  private intents = 0;
  readonly log: { entry: Entry; now: string }[] = [];

  constructor(opts: { policy?: PolicyJson; genesis?: boolean } = {}) {
    if (opts.genesis !== false) {
      const r = this.do("govReg", "GENESIS", genesisBody(opts.policy ?? DEFAULT_POLICY));
      expect(r).toEqual({ ok: true });
    }
  }

  get now(): string {
    return iso(this.nowMs);
  }

  advance(seconds: number): this {
    this.nowMs += seconds * 1000;
    return this;
  }

  nextIntent(): string {
    return ulid(++this.intents);
  }

  sign(who: PersonName | Person, kind: EntryKind, body: unknown, o: SignOptions = {}): Entry {
    const p = typeof who === "string" ? P[who] : who;
    const signed: SignedJson = {
      v: 1,
      logId: o.logId ?? LOG_ID,
      intentId: o.intentId ?? this.nextIntent(),
      kind,
      keyId: o.keyId ?? p.keyId,
      signedAt: o.signedAt ?? this.now,
      body: body as JsonValue,
    };
    return signEntry(o.seq ?? this.state.nextSeq, signed, p.sk);
  }

  apply(entry: unknown): ApplyResult {
    const before = stateHash(this.state);
    const r = applyEntry(this.state, entry, { now: this.now });
    if (r.ok) this.log.push({ entry: entry as Entry, now: this.now });
    else expect(stateHash(this.state), "rejection must not change state").toBe(before);
    return r;
  }

  do(who: PersonName | Person, kind: EntryKind, body: unknown, o: SignOptions = {}): ApplyResult {
    return this.apply(this.sign(who, kind, body, o));
  }

  /** Applies and asserts success. Returns the entry's seq. */
  ok(who: PersonName | Person, kind: EntryKind, body: unknown): number {
    const seq = this.state.nextSeq;
    expect(this.do(who, kind, body)).toEqual({ ok: true });
    return seq;
  }

  /** Applies and asserts the given rejection code. */
  fails(who: PersonName | Person, kind: EntryKind, body: unknown, code: string): void {
    expect(this.do(who, kind, body)).toEqual({ ok: false, code });
  }

  propose(who: PersonName | Person, action: Record<string, unknown>): number {
    return this.ok(who, "PROPOSE", { action });
  }

  approve(who: PersonName | Person, proposalSeq: number): number {
    return this.ok(who, "APPROVE", { proposalSeq });
  }

  execute(who: PersonName | Person, proposalSeq: number): number {
    return this.ok(who, "EXECUTE", { proposalSeq });
  }

  /** Opens an account via PROPOSE + manager APPROVE + EXECUTE and optionally funds it. */
  openAccount(name: string, depositRupees = 0): string {
    const ref = acct(name);
    const p = this.propose("teller1", { type: "ACCOUNT_OPEN", accountRef: ref, kycDocHash: HASH });
    this.approve("manager1", p);
    this.execute("teller1", p);
    // Large balances are deposited in tier-free chunks (deposits have no cap).
    if (depositRupees > 0) {
      this.ok("teller1", "DEPOSIT", {
        accountRef: ref,
        amountPaisa: npr(depositRupees),
        channel: "COUNTER",
      });
    }
    return ref;
  }

  balance(ref: string): bigint {
    return this.state.accounts.get(ref)?.balance ?? -1n;
  }
}

/** The witness account index: seqs touching each account, judged as the witness does. */
export function accountIndex(log: Ledger["log"]): Map<string, number[]> {
  const index = new Map<string, number[]>();
  const state = initialState(LOG_ID);
  for (const { entry, now } of log) {
    const before = structuredClone(state);
    expect(applyEntry(state, entry, { now }).ok).toBe(true);
    const refs = new Set(accountsTouched(entry, before));
    if (entry.signed.kind === "PROPOSE")
      for (const r of proposalAccounts(state, entry.seq, before)) refs.add(r);
    for (const r of refs) index.set(r, [...(index.get(r) ?? []), entry.seq]);
  }
  return index;
}

/** What a witness serves for an account: its entries plus every PROPOSE they reference. */
export function served(log: Ledger["log"], seqs: number[]): Entry[] {
  const bySeq = new Map(log.map((x) => [x.entry.seq, x.entry]));
  const out = new Set(seqs);
  for (const seq of seqs) {
    const p = (bySeq.get(seq)?.signed.body as { proposalSeq?: unknown }).proposalSeq;
    if (typeof p === "number") out.add(p);
  }
  return [...out].map((seq) => bySeq.get(seq) as Entry);
}
