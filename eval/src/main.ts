/**
 * `pnpm eval`: the attack suite against Saakshi and the conventional baseline, then the
 * performance measurements, written to eval/results.md and eval/results.json.
 *
 *   pnpm eval                 full run (spec scale: 1,000 members × 90 days, 5 runs per attack,
 *                             5 minutes of load); takes the better part of an hour
 *   pnpm eval --quick         small scale, 1 run per attack, 20 s of load (eval/results-quick.*)
 *   --runs N  --seed S  --only E1,E5  --no-attacks  --no-perf  --no-browser
 *   --keep-perf               measure the attacks only, and keep the stored performance section,
 *                             labelled with the run it came from
 */
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus, release, totalmem, type } from "node:os";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { renderMarkdown, type Results } from "./report.ts";
import { runAttacks } from "./run.ts";
import { runPerf } from "./perf/index.ts";

const { values } = parseArgs({
  options: {
    quick: { type: "boolean", default: false },
    runs: { type: "string" },
    seed: { type: "string", default: "20261225" },
    only: { type: "string" },
    "no-attacks": { type: "boolean", default: false },
    "no-perf": { type: "boolean", default: false },
    "no-browser": { type: "boolean", default: false },
    "keep-perf": { type: "boolean", default: false },
  },
});
const quick = values.quick;
const log = (line: string) => {
  process.stdout.write(`${line}\n`);
};

function commit(): string {
  try {
    const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim();
    const dirty =
      execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim() !== "";
    return dirty ? `${sha} + uncommitted changes` : sha;
  } catch {
    return "unknown";
  }
}

const stem = quick ? "results-quick" : "results";
const md = fileURLToPath(new URL(`../${stem}.md`, import.meta.url));
const json = fileURLToPath(new URL(`../${stem}.json`, import.meta.url));

const results: Results = {
  env: {
    generatedAt: new Date().toISOString(),
    mode: quick ? "quick" : "full",
    commit: commit(),
    node: process.versions.node,
    os: `${type()} ${release()}`,
    cpu: `${cpus()[0]?.model.trim() ?? "unknown CPU"} × ${String(cpus().length)}`,
    memoryGb: Math.round(totalmem() / 1024 ** 3),
  },
  attacks: null,
  perf: null,
};

if (!values["no-attacks"]) {
  const runs = Number(values.runs ?? (quick ? 1 : 5));
  const seed = Number(values.seed);
  log(`attack suite: ${String(runs)} run(s) per attack per system`);
  const only = values.only?.split(",").map((s) => s.trim());
  results.attacks = {
    runs,
    seed,
    results: await runAttacks({
      runs,
      seed,
      ...(only === undefined ? {} : { only }),
      onProgress: log,
    }),
  };
}
if (values["keep-perf"]) {
  const stored = JSON.parse(readFileSync(json, "utf8")) as Results;
  results.perf = stored.perf;
  results.perfEnv = stored.perfEnv ?? stored.env;
} else if (!values["no-perf"]) {
  log("performance");
  results.perf = await runPerf({
    quick,
    browser: !values["no-browser"],
    seed: Number(values.seed),
    onProgress: log,
  });
}

writeFileSync(md, renderMarkdown(results));
writeFileSync(json, `${JSON.stringify(results, null, 2)}\n`);
log(`wrote ${md} and ${json}`);
