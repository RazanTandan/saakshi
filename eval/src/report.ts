/** Renders `results.md` from what one `pnpm eval` run measured. Nothing here is estimated. */
import type { AttackResult, SystemSummary } from "./run.ts";
import type { BrowserResult, BundleResult } from "./perf/browser.ts";
import type { LoadResult, ReadResult } from "./perf/live.ts";

export interface Environment {
  generatedAt: string;
  mode: "full" | "quick";
  commit: string;
  node: string;
  os: string;
  cpu: string;
  memoryGb: number;
}

export interface ScaleResult {
  members: number;
  days: number;
  entries: number;
  busyEntries: number;
  fillSeconds: number;
  sequencerBootMs: number;
  witnessBootMs: number;
  serverBootMs: number;
  serverRssAfterBootMb: number;
  /** The databases' own process (the stand-in for external Postgres); not the server's memory. */
  dbRssMb: number;
}

export interface PerfResult {
  scale: ScaleResult;
  load: LoadResult | null;
  reads: ReadResult | null;
  browser: BrowserResult | { skipped: string };
  bundle: BundleResult | null;
}

export interface Results {
  env: Environment;
  attacks: { runs: number; seed: number; results: AttackResult[] } | null;
  perf: PerfResult | null;
  /** Set when the performance section was kept from an earlier run (`--keep-perf`). */
  perfEnv?: Environment;
}

const pct = (n: number, d: number): string => `${String(n)}/${String(d)}`;
const ms = (v: number): string =>
  Number.isNaN(v) ? "n/a" : v >= 10_000 ? `${(v / 1000).toFixed(1)} s` : `${v.toFixed(0)} ms`;
const kb = (b: number): string => `${(b / 1024).toFixed(1)} KB`;
const num = (n: number): string => n.toLocaleString("en-US");

function cell(s: SystemSummary | null, field: "prevented" | "detected"): string {
  if (s === null) return "n/a";
  const errs = s.errors.length > 0 ? ` (${String(s.errors.length)} errored)` : "";
  return `${pct(s[field], s.runs)}${errs}`;
}

function sees(s: SystemSummary | null): string {
  if (s === null || s.memberSees === null) return "—";
  return pct(s.memberSees, s.runs);
}

function met(r: AttackResult): string {
  const parts = [r.baseline?.meetsExpectation, r.saakshi.meetsExpectation];
  if (parts.every((p) => p === null || p === undefined)) return "—";
  return parts.some((p) => p === false) ? "**differs**" : "yes";
}

function attacksSection(a: NonNullable<Results["attacks"]>): string[] {
  const out: string[] = [];
  out.push("## 1. Attack suite (E1–E13)", "");
  out.push(
    `Each attack ran **${String(a.runs)}** time(s) against each system, each run on a fresh ledger with its own random amounts (seed ${String(a.seed)}; run *k* of attack *i* uses seed ${String(a.seed)} + 1000·*i* + *k*, the same for both systems).`,
    "",
    "- **Prevented**: the attacker's goal did not take effect in the record the system treats as the truth (Saakshi: what the witnesses hold and the portal verifies; baseline: the database).",
    "- **Detected**: something flagged it without anyone having to suspect it first: a witness alert, the sequencer refusing to start on its own database, a failed portal verification, or the baseline auditor's checks (balances against transactions, the audit log against transactions, approvals behind large withdrawals). A member noticing a wrong balance is not counted.",
    "- **Member sees**: runs in which a member who checks their own account would see the attack's effect (only reported where that is the question).",
    "",
    "| ID | Attack | Baseline prevented | Baseline detected | Saakshi prevented | Saakshi detected | Member sees (baseline / Saakshi) | Plan's expectation met |",
    "|---|---|---|---|---|---|---|---|",
  );
  for (const r of a.results) {
    out.push(
      `| ${r.id} | ${r.title} | ${cell(r.baseline, "prevented")} | ${cell(r.baseline, "detected")} | ${cell(r.saakshi, "prevented")} | ${cell(r.saakshi, "detected")} | ${sees(r.baseline)} / ${sees(r.saakshi)} | ${met(r)} |`,
    );
  }
  out.push("", "### What happened in each attack", "");
  out.push("The evidence lines are from run 1, as the harness recorded them.", "");
  for (const r of a.results) {
    out.push(`#### ${r.id}: ${r.title}`, "");
    out.push(`- **Attacker:** ${r.attacker}`);
    out.push(
      `- **Plan expected:** baseline: ${r.expected.baseline}; Saakshi: ${r.expected.saakshi}`,
    );
    if (r.note !== undefined) out.push(`- **Note:** ${r.note}`);
    out.push("");
    for (const [name, s] of [
      ["Baseline", r.baseline],
      ["Saakshi", r.saakshi],
    ] as const) {
      if (s === null) {
        out.push(`*${name}:* not applicable.`, "");
        continue;
      }
      out.push(`*${name}:*`, "");
      for (const line of s.example) out.push(`1. ${line}`);
      for (const e of s.errors) out.push(`- error: ${e}`);
      out.push("");
    }
  }
  return out;
}

interface Row {
  measure: string;
  target: string;
  measured: string;
  ok: boolean | null;
}

function perfSection(p: PerfResult, mode: Environment["mode"]): string[] {
  const s = p.scale;
  const rows: Row[] = [];
  if (p.load !== null) {
    const l = p.load;
    rows.push({
      measure: `Submit → committed latency, p95 (p50), under ${String(l.offeredPerSec)} entries/s`,
      target: "p95 ≤ 5 s",
      measured: `${ms(l.latencyMs.p95)} (${ms(l.latencyMs.p50)}); max ${ms(l.latencyMs.max)}`,
      ok: l.latencyMs.p95 <= 5000,
    });
    rows.push({
      measure: `Sustained throughput (${String(l.seconds)} s at ${String(l.offeredPerSec)}/s offered)`,
      target: "50 entries/s for 5 min",
      measured: `${l.achievedPerSec.toFixed(1)} entries/s committed while sending; ${num(l.committed)} of ${num(l.submitted)} committed in the end, ${String(l.rejected)} rejected; at most ${num(l.maxBacklog)} waiting at once`,
      ok: l.seconds >= 300 ? l.achievedPerSec >= l.offeredPerSec * 0.98 && l.rejected === 0 : null,
    });
  }
  rows.push({
    measure: `Sequencer boot replay, ${num(s.entries)} entries`,
    target: "≤ 3 s at 150,000",
    measured: ms(s.sequencerBootMs),
    ok: s.entries >= 150_000 ? s.sequencerBootMs <= 3000 : null,
  });
  rows.push({
    measure: `Whole co-hosted server boot (sequencer + 3 witnesses), ${num(s.entries)} entries`,
    target: "(none; for context)",
    measured: `${ms(s.serverBootMs)} (one witness alone: ${ms(s.witnessBootMs)})`,
    ok: null,
  });
  if (p.reads !== null) {
    const r = p.reads;
    rows.push({
      measure: "Staff account view (HTTP), p95 (p50)",
      target: "≤ 300 ms",
      measured: `${ms(r.staffAccountViewMs.p95)} (${ms(r.staffAccountViewMs.p50)})`,
      ok: s.entries >= 150_000 ? r.staffAccountViewMs.p95 <= 300 : null,
    });
    rows.push({
      measure: "Witness account route with proofs (HTTP), p95 (p50)",
      target: "(none)",
      measured: `${ms(r.witnessAccountMs.p95)} (${ms(r.witnessAccountMs.p50)})`,
      ok: null,
    });
  }
  if ("skipped" in p.browser) {
    rows.push({
      measure: "Portal verification in a throttled browser",
      target: "500 entries ≤ 2 s",
      measured: `not measured: ${p.browser.skipped}`,
      ok: null,
    });
  } else {
    const b = p.browser;
    rows.push({
      measure: `Portal verification in a browser, ${String(p.reads?.busyAccount.entries ?? "?")}-entry account, CPU slowed ${String(b.cpuSlowdown)}×, p50 of ${String(b.runs)}`,
      target: "500 entries ≤ 2 s",
      measured: `${ms(b.verifyMs.p50)} (max ${ms(b.verifyMs.max)})`,
      ok: (p.reads?.busyAccount.entries ?? 0) >= 500 ? b.verifyMs.p50 <= 2000 : null,
    });
  }
  if (p.bundle !== null) {
    rows.push({
      measure: "Portal JavaScript, gzip",
      target: "≤ 200 KB",
      measured: `${kb(p.bundle.portalJsGzipBytes)} (${kb(p.bundle.portalJsBytes)} raw)`,
      ok: p.bundle.portalJsGzipBytes <= 200 * 1024,
    });
  }
  const peak = Math.max(s.serverRssAfterBootMb, p.load?.peakRssMb ?? 0);
  rows.push({
    measure: `Co-hosted server resident memory (peak over boot and load), ${num(s.entries)} entries`,
    target: "≤ 512 MB",
    measured: `${peak.toFixed(0)} MB (after boot: ${s.serverRssAfterBootMb.toFixed(0)} MB); the databases' own process, not counted: ${s.dbRssMb.toFixed(0)} MB`,
    ok: peak <= 512,
  });

  const out: string[] = ["## 2. Performance against the Spec 06 targets", ""];
  out.push(
    `Measured on a synthetic history of **${num(s.entries)} entries**: ${num(s.members)} members over ${String(s.days)} days, plus one busy account with ${String(s.busyEntries)} transactions${mode === "quick" ? " (quick mode: below the targets' scale, so scale-dependent targets are not judged)" : ""}. The history was written through the normal write path (sequencer intake, sealing, replication, cosigning by all three witnesses) in ${s.fillSeconds.toFixed(0)} s, then the real co-hosted server (\`start()\`, what \`pnpm start\` runs) was started on those databases in its own process and measured over HTTP.`,
    "",
    "| Measure | Target | Measured | Met |",
    "|---|---|---|---|",
  );
  for (const r of rows)
    out.push(
      `| ${r.measure} | ${r.target} | ${r.measured} | ${r.ok === null ? "—" : r.ok ? "yes" : "**no**"} |`,
    );
  if (p.reads !== null) {
    const r = p.reads;
    out.push(
      "",
      "### Proof sizes (no targets)",
      "",
      `- Inclusion proof at tree size ${num(r.treeSize)}: at most ${String(r.busyAccount.proofHashesMax)} hashes (${String(r.busyAccount.proofHashesMax * 32)} bytes).`,
      `- Consistency proof from size ${num(r.consistencyProof.first)} to ${num(r.consistencyProof.second)}: ${String(r.consistencyProof.hashes)} hashes (${String(r.consistencyProof.bytes)} bytes).`,
      `- The busy account's witness reply (${String(r.busyAccount.entries)} entries, each with its proof): ${kb(r.busyAccount.replyBytes)}, ${kb(r.busyAccount.replyGzipBytes)} gzipped; served in ${ms(r.busyAccount.routeMs)}.`,
      `- Portal verification in Node (no throttling), median of 5: typical member ${ms(r.portalNodeVerifyMs.typical)}, busy member ${ms(r.portalNodeVerifyMs.busy)}.`,
    );
  }
  return out;
}

export function renderMarkdown(r: Results): string {
  const e = r.env;
  const out: string[] = [
    "# Saakshi evaluation results",
    "",
    `> Written by \`pnpm eval${e.mode === "quick" ? " --quick" : ""}\` on ${e.generatedAt} (${e.mode} mode) at commit \`${e.commit}\`.`,
    `> Machine: ${e.cpu}, ${String(e.memoryGb)} GB RAM, ${e.os}, Node ${e.node}.`,
    "",
    `Every number below was measured by the harness${r.perfEnv === undefined ? " in this run" : ": the attacks in this run, the performance in the earlier run named in section 2"}. Nothing is estimated or copied from elsewhere; where a target was missed, it says so. How the harness works, what the baseline is and what these results do not show are in [ADR-0016](../docs/adr/0016-evaluation-harness.md).`,
    "",
  ];
  if (r.attacks !== null) out.push(...attacksSection(r.attacks), "");
  if (r.perf !== null) {
    const section = perfSection(r.perf, (r.perfEnv ?? e).mode);
    const from = r.perfEnv;
    if (from !== undefined)
      section.splice(
        2,
        0,
        `> **Not measured again in this run.** From the run on ${from.generatedAt} at commit \`${from.commit}\` (${from.cpu}, ${from.os}).`,
        "",
      );
    out.push(...section, "");
  }
  return `${out.join("\n").trimEnd()}\n`;
}
