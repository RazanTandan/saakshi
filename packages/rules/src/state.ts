import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { base64urlnopad } from "@scure/base";
import {
  jcsBytes,
  type Action,
  type OrgId,
  type Policy,
  type Role,
  type RoleReq,
} from "@saakshi/shared";

export type KeyStatus = "ACTIVE" | "REVOKED";

export interface KeyRecord {
  publicKey: Uint8Array;
  role: Role;
  personId: string;
  orgId: OrgId;
  branchId?: string;
  status: KeyStatus;
  addedSeq: number;
}

export interface Account {
  status: "OPEN" | "CLOSED";
  balance: bigint;
  openedSeq: number;
}

export interface Loan {
  borrower: string;
  principal: bigint;
  outstanding: bigint;
  disbursedSeq: number;
}

export type Flag = "RELATED_PARTY" | "LARGE" | "EXPOSURE_LIMIT";

export interface Approval {
  keyId: string;
  personId: string;
  role: Role;
  orgId: OrgId;
  /** Index into `Proposal.required` that this approval fills. */
  slot: number;
}

export type ProposalStatus = "OPEN" | "EXECUTED" | "CANCELLED" | "VETOED";

export interface Proposal {
  seq: number;
  proposerKey: string;
  proposerPerson: string;
  action: Action;
  flags: Flag[];
  /** Snapshot of the policy requirements at proposal time. */
  required: RoleReq[];
  approvals: Approval[];
  proposedAt: number;
  eta: number;
  expiresAt: number;
  vetoBy: Role[];
  status: ProposalStatus;
  closedSeq?: number;
  closedAt?: number;
}

/** What a reversible entry did, so a REVERSAL can apply the exact inverse (Spec 02 §6). */
export type Effect =
  | { type: "DEPOSIT"; accountRef: string; amount: bigint; branchId: string }
  | { type: "WITHDRAWAL"; accountRef: string; amount: bigint; branchId: string }
  | {
      type: "REPAYMENT";
      loanId: string;
      amount: bigint;
      source: "CASH" | "ACCOUNT";
      branchId: string;
    };

export interface CashVariance {
  seq: number;
  branchId: string;
  expected: bigint;
  counted: bigint;
}

/** What one person has paid out in direct withdrawals on `day` (see `ledgerDay`). */
export interface DirectPaid {
  day: number;
  total: bigint;
}

export interface State {
  logId: string;
  nextSeq: number;
  /** `null` until GENESIS is applied. */
  policy: Policy | null;
  witnesses: Map<string, Uint8Array>;
  registry: Map<string, KeyRecord>;
  activeKeyByPerson: Map<string, string>;
  accounts: Map<string, Account>;
  loans: Map<string, Loan>;
  outstandingByBorrower: Map<string, bigint>;
  proposals: Map<number, Proposal>;
  /** OPEN withdrawal proposals per account. Holds count only while not expired. */
  holdsByAccount: Map<string, Set<number>>;
  /** OPEN reversal proposal per target seq. */
  pendingReversal: Map<number, number>;
  effects: Map<number, Effect>;
  reversed: Set<number>;
  vault: Map<string, bigint>;
  /** Latest day's direct withdrawals per person; empty while the policy has no daily limit. */
  directPaid: Map<string, DirectPaid>;
  usedIntents: Set<string>;
  cashVariances: CashVariance[];
}

export function initialState(logId: string): State {
  return {
    logId,
    nextSeq: 0,
    policy: null,
    witnesses: new Map(),
    registry: new Map(),
    activeKeyByPerson: new Map(),
    accounts: new Map(),
    loans: new Map(),
    outstandingByBorrower: new Map(),
    proposals: new Map(),
    holdsByAccount: new Map(),
    pendingReversal: new Map(),
    effects: new Map(),
    reversed: new Set(),
    vault: new Map(),
    directPaid: new Map(),
    usedIntents: new Set(),
    cashVariances: [],
  };
}

/** Unwraps a value that earlier checks guarantee to exist. Throws only on an engine bug. */
export function must<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new Error(`internal: missing ${what}`);
  return value;
}

export function addTo(map: Map<string, bigint>, key: string, delta: bigint): void {
  map.set(key, (map.get(key) ?? 0n) + delta);
}

export function isExpired(p: Proposal, nowMs: number): boolean {
  return nowMs > p.expiresAt;
}

export function isLive(p: Proposal, nowMs: number): boolean {
  return p.status === "OPEN" && !isExpired(p, nowMs);
}

/** Sum of OPEN, non-expired withdrawal holds on an account. */
export function activeHolds(state: State, accountRef: string, nowMs: number): bigint {
  let total = 0n;
  for (const seq of state.holdsByAccount.get(accountRef) ?? []) {
    const p = state.proposals.get(seq);
    if (p !== undefined && isLive(p, nowMs) && p.action.type === "WITHDRAWAL") {
      total += p.action.amountPaisa;
    }
  }
  return total;
}

export function available(state: State, accountRef: string, nowMs: number): bigint {
  const account = state.accounts.get(accountRef);
  if (account === undefined) return 0n;
  return account.balance - activeHolds(state, accountRef, nowMs);
}

/** Nepal Standard Time is UTC+05:45 all year (no daylight saving). */
const NPT_OFFSET_MS = (5 * 60 + 45) * 60_000;

/** Nepal calendar day number. Entries are judged at their checkpoint's time, so all nodes agree. */
export function ledgerDay(nowMs: number): number {
  return Math.floor((nowMs + NPT_OFFSET_MS) / 86_400_000);
}

/** What this person has already paid out in direct withdrawals today (ADR-0020). */
export function directPaidToday(state: State, personId: string, nowMs: number): bigint {
  const paid = state.directPaid.get(personId);
  return paid?.day === ledgerDay(nowMs) ? paid.total : 0n;
}

// ---------------------------------------------------------------------------
// Canonical serialization and stateHash

type Canonical = null | boolean | number | string | Canonical[] | { [key: string]: Canonical };

function compareKeys(a: string | number, b: string | number): number {
  if (typeof a === "number" && typeof b === "number") return a - b;
  const sa = String(a);
  const sb = String(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function toCanonical(value: unknown): Canonical {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number") return value;
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Uint8Array) return base64urlnopad.encode(value);
  if (Array.isArray(value)) return value.map(toCanonical);
  if (value instanceof Set) {
    return [...(value as Set<string | number>)].sort(compareKeys).map(toCanonical);
  }
  const out = Object.create(null) as Record<string, Canonical>;
  if (value instanceof Map) {
    for (const [k, v] of value as Map<string | number, unknown>) out[String(k)] = toCanonical(v);
    return out;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toCanonical(v);
    }
    return out;
  }
  throw new TypeError(`cannot canonicalize ${typeof value}`);
}

/** Canonical JSON text of the full state (maps and sets sorted, bigints as decimal strings). */
export function canonicalState(state: State): string {
  return new TextDecoder().decode(jcsBytes(toCanonical(state)));
}

/** SHA-256 (hex) of the canonical state. Equal on every node that replayed the same entries. */
export function stateHash(state: State): string {
  return bytesToHex(sha256(jcsBytes(toCanonical(state))));
}
