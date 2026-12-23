/**
 * Submits a signed entry and follows it until the ledger settles it. A `seq` from the 202 is
 * provisional (ADR-0011): only "committed" (≥ 2 witness cosignatures) may release cash. The
 * tracker listens for server-sent events and also polls, so a dropped event stream cannot
 * leave a teller waiting forever; after the timeout (30 s, Spec 01 J2) it reports "timeout"
 * and the entry may still commit later.
 */
import type { Api } from "./api.ts";
import type { SignedIntent } from "./signer.ts";

export interface Accepted {
  intentId: string;
  seq: number;
  /** "witness-quorum-unavailable" when fewer than 2 witnesses are reachable right now. */
  warning?: string;
}

export type Outcome =
  | { status: "committed"; seq: number; treeSize: number; cosignatures: number }
  | { status: "rejected"; code: string }
  | { status: "timeout"; seq: number };

export async function submitIntent(api: Api, intent: SignedIntent): Promise<Accepted> {
  return api.post<Accepted>("/v1/intents", intent.payload);
}

interface IntentStatus {
  status: "pending" | "committed" | "rejected";
  seq?: number;
  rejectCode?: string;
  committedCheckpoint?: { treeSize: number; cosignatures: unknown[] };
}

/** Minimal event source: the app passes the /v1/events stream, tests pass a fake. */
export interface EventFeed {
  subscribe(listener: (event: { type: string; intentId?: string }) => void): () => void;
}

export interface TrackOptions {
  timeoutMs?: number;
  pollMs?: number;
  events?: EventFeed;
  signal?: AbortSignal;
}

export function trackIntent(
  api: Api,
  accepted: Accepted,
  opts: TrackOptions = {},
): Promise<Outcome> {
  const timeoutMs = opts.timeoutMs ?? 30_000;
  const pollMs = opts.pollMs ?? 1_000;
  return new Promise<Outcome>((resolve) => {
    let done = false;
    let polling = false;
    let again = false; // an event arrived during a poll: check once more afterwards
    const timers: ReturnType<typeof setTimeout>[] = [];
    let unsubscribe: () => void = () => undefined;

    const finish = (outcome: Outcome) => {
      if (done) return;
      done = true;
      for (const t of timers) clearTimeout(t);
      clearInterval(interval);
      unsubscribe();
      resolve(outcome);
    };

    const check = async (): Promise<void> => {
      if (done) return;
      if (polling) {
        again = true;
        return;
      }
      polling = true;
      try {
        const s = await api.get<IntentStatus>(`/v1/intents/${accepted.intentId}`);
        if (s.status === "committed" && s.committedCheckpoint !== undefined) {
          finish({
            status: "committed",
            seq: s.seq ?? accepted.seq,
            treeSize: s.committedCheckpoint.treeSize,
            cosignatures: s.committedCheckpoint.cosignatures.length,
          });
        } else if (s.status === "rejected") {
          finish({ status: "rejected", code: s.rejectCode ?? "rejected" });
        }
      } catch {
        // offline or server busy: keep polling until the timeout
      } finally {
        polling = false;
      }
      if (again) {
        again = false;
        await check();
      }
    };

    const interval = setInterval(() => void check(), pollMs);
    timers.push(
      setTimeout(() => {
        finish({ status: "timeout", seq: accepted.seq });
      }, timeoutMs),
    );
    if (opts.events !== undefined) {
      unsubscribe = opts.events.subscribe((e) => {
        if (e.intentId === accepted.intentId) void check();
      });
    }
    opts.signal?.addEventListener("abort", () => {
      finish({ status: "timeout", seq: accepted.seq });
    });
    void check();
  });
}
