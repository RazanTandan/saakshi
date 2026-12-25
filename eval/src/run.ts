/** Runs the attack suite: every attack N times against each system, each run on fresh state. */
import { AUTHORITY_ATTACKS } from "./attacks/authority.ts";
import { Rng, type Attack, type AttackId, type Expect, type Outcome } from "./attacks/kit.ts";
import { TAMPER_ATTACKS } from "./attacks/tamper.ts";

export const ATTACKS: Attack[] = [...TAMPER_ATTACKS, ...AUTHORITY_ATTACKS];

export interface SystemSummary {
  runs: number;
  prevented: number;
  detected: number;
  /** Runs in which a member who checks would see the effect (null: not reported by the attack). */
  memberSees: number | null;
  /** Runs that crashed instead of producing an outcome (counted as neither). */
  errors: string[];
  /** The evidence of the first run, as an example. */
  example: string[];
  /** Whether every run met the plan's expectation (null: no expectation to check). */
  meetsExpectation: boolean | null;
}

export interface AttackResult {
  id: AttackId;
  title: string;
  attacker: string;
  expected: Attack["expected"];
  note?: string;
  baseline: SystemSummary | null;
  saakshi: SystemSummary;
}

function meets(o: Outcome, e: Expect): boolean {
  return (
    (e.prevented === undefined || o.prevented === e.prevented) &&
    (e.detected === undefined || o.detected === e.detected)
  );
}

async function runSystem(
  fn: (rng: Rng) => Promise<Outcome>,
  expect: Expect | null,
  runs: number,
  seedOf: (run: number) => number,
): Promise<SystemSummary> {
  const s: SystemSummary = {
    runs,
    prevented: 0,
    detected: 0,
    memberSees: null,
    errors: [],
    example: [],
    meetsExpectation: expect === null ? null : true,
  };
  for (let run = 0; run < runs; run++) {
    let o: Outcome;
    try {
      o = await fn(new Rng(seedOf(run)));
    } catch (e) {
      s.errors.push(
        `run ${String(run + 1)} (seed ${String(seedOf(run))}): ${e instanceof Error ? e.message : String(e)}`,
      );
      if (s.meetsExpectation !== null) s.meetsExpectation = false;
      continue;
    }
    if (o.prevented) s.prevented++;
    if (o.detected) s.detected++;
    if (o.memberSees !== undefined) s.memberSees = (s.memberSees ?? 0) + (o.memberSees ? 1 : 0);
    if (s.example.length === 0) s.example = o.evidence;
    if (expect !== null && !meets(o, expect)) s.meetsExpectation = false;
  }
  return s;
}

export interface RunOptions {
  runs: number;
  seed: number;
  only?: readonly string[];
  onProgress?: (line: string) => void;
}

/**
 * Both systems get the same seed in a given run, so they face the same amounts. Seeds are
 * `seed + 1000 * attack index + run`: any single run can be repeated from the report.
 */
export async function runAttacks(opts: RunOptions): Promise<AttackResult[]> {
  const out: AttackResult[] = [];
  for (const [i, a] of ATTACKS.entries()) {
    if (opts.only !== undefined && !opts.only.includes(a.id)) continue;
    const seedOf = (run: number) => opts.seed + 1000 * i + run;
    const t0 = performance.now();
    const baseline =
      a.baseline === null
        ? null
        : await runSystem(a.baseline, a.expect.baseline, opts.runs, seedOf);
    const saakshi = await runSystem((rng) => a.saakshi(rng), a.expect.saakshi, opts.runs, seedOf);
    const r: AttackResult = {
      id: a.id,
      title: a.title,
      attacker: a.attacker,
      expected: a.expected,
      baseline,
      saakshi,
    };
    if (a.note !== undefined) r.note = a.note;
    out.push(r);
    opts.onProgress?.(
      `${a.id}: baseline ${baseline === null ? "n/a" : `${String(baseline.prevented)}/${String(baseline.runs)} prevented`}, saakshi ${String(saakshi.prevented)}/${String(saakshi.runs)} prevented, ${String(saakshi.detected)}/${String(saakshi.runs)} detected (${((performance.now() - t0) / 1000).toFixed(1)} s)`,
    );
  }
  return out;
}
