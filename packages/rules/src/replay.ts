import { applyEntry, type ApplyResult } from "./engine.ts";
import { initialState, type State } from "./state.ts";

export interface ReplayStep {
  readonly entry: unknown;
  /** Timestamp of the checkpoint that first included the entry. */
  readonly now: string;
}

export interface ReplayResult {
  readonly state: State;
  readonly results: ApplyResult[];
}

/** Replays entries from an empty state. Rejected entries are reported and skipped. */
export function replay(
  logId: string,
  steps: Iterable<ReplayStep>,
  state: State = initialState(logId),
): ReplayResult {
  const results: ApplyResult[] = [];
  for (const step of steps) results.push(applyEntry(state, step.entry, { now: step.now }));
  return { state, results };
}
