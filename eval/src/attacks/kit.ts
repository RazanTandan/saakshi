/** The shape every attack shares, and the helpers the attack scripts use. */
import type { Reply } from "@saakshi/api";
import { AppError, ConventionalLedger } from "../baseline.ts";
import { Lab } from "../lab.ts";

export type AttackId = `E${number}`;

export interface Outcome {
  /** The attacker's goal did not take effect in the record the system treats as the truth. */
  prevented: boolean;
  /**
   * Something flagged it without anyone having to suspect it first: a witness alert, the
   * sequencer refusing to start on its own database, a failed portal verification, or an
   * auditor's consistency check. A member noticing a wrong balance is not counted here.
   */
  detected: boolean;
  /** Would a member who checks their own account see the attack's effect? */
  memberSees?: boolean;
  /** What happened, step by step, as measured. */
  evidence: string[];
}

/** The expectation from the evaluation plan (04_SCOPE §4), as checkable fields. */
export interface Expect {
  prevented?: boolean;
  detected?: boolean;
}

export interface Attack {
  id: AttackId;
  title: string;
  /** Who attacks, in both systems. */
  attacker: string;
  /** The plan's expectation, in its words... */
  expected: { baseline: string; saakshi: string };
  /** ...and as fields the measured outcome is compared with (null: not applicable). */
  expect: { baseline: Expect | null; saakshi: Expect };
  /** What a reader needs to interpret the result, stated so it stays true run to run. */
  note?: string;
  /** Saakshi's measured outcome is known to differ from the plan (explained in `note`). */
  differsFromPlan?: true;
  /** Null when the attack has no meaning against the baseline. */
  baseline: ((rng: Rng) => Promise<Outcome>) | null;
  saakshi(rng: Rng): Promise<Outcome>;
}

/** Deterministic random numbers (mulberry32), so a run can be repeated from its seed. */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** An integer in [lo, hi]. */
  int(lo: number, hi: number): number {
    return lo + Math.floor(this.next() * (hi - lo + 1));
  }

  /** Whole rupees in [lo, hi], rounded to the nearest 100. */
  rupees(lo: number, hi: number): number {
    return Math.round(this.int(lo, hi) / 100) * 100;
  }
}

export async function withLab<T>(fn: (lab: Lab) => Promise<T>): Promise<T> {
  const lab = await Lab.open();
  try {
    return await fn(lab);
  } finally {
    await lab.close();
  }
}

export async function withLedger<T>(fn: (db: ConventionalLedger) => Promise<T>): Promise<T> {
  const db = await ConventionalLedger.open();
  try {
    return await fn(db);
  } finally {
    await db.close();
  }
}

export const accepted = (r: Reply): boolean => r.status === 200 || r.status === 202;

/** A reply in a few words: `422 insufficient-approvals`, `200 cosigned`. */
export function said(r: Reply): string {
  const b = r.body;
  const parts = [b["error"], b["code"], b["status"]].filter((x) => typeof x === "string");
  if (b["cosignature"] !== undefined) parts.push("cosigned");
  return `${String(r.status)} ${parts.join(" ")}`.trim();
}

/** Runs a baseline step; returns null if it succeeded, or the error code that stopped it. */
export async function attempt(fn: () => Promise<unknown>): Promise<string | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    if (e instanceof AppError) return e.code;
    return e instanceof Error ? (e.message.split("\n")[0] ?? "error") : String(e);
  }
}

/** Alerts raised since `before` (a snapshot from `lab.allAlerts()`). */
export async function newAlerts(lab: Lab, before: readonly string[]): Promise<string[]> {
  const now = await lab.allAlerts();
  const left = [...before];
  return now.filter((a) => {
    const i = left.indexOf(a);
    if (i === -1) return true;
    left.splice(i, 1);
    return false;
  });
}

/** `Rs 1,23,456` for a paisa amount (Nepali digit grouping), for evidence lines. */
export function rs(paisa: bigint | null): string {
  if (paisa === null) return "none";
  const rupees = paisa / 100n;
  const s = rupees.toString();
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `Rs ${rest === "" ? last3 : `${rest},${last3}`}`;
}

/** The baseline auditor's verdict as evidence, and whether it found anything. */
export async function auditorCheck(db: ConventionalLedger, evidence: string[]): Promise<boolean> {
  const findings = await db.auditorFindings();
  evidence.push(
    findings.length === 0
      ? "auditor's checks (balances vs transactions, audit log, approvals): nothing found"
      : `auditor's checks found: ${findings.join("; ")}`,
  );
  return findings.length > 0;
}
