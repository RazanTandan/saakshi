import { afterEach, describe, expect, it, vi } from "vitest";
import { Api } from "../src/lib/api.ts";
import { trackIntent, type EventFeed } from "../src/lib/intents.ts";

/** An Api whose GET /v1/intents/:id answers from a script, one reply per call. */
function scriptedApi(replies: unknown[]) {
  const calls: string[] = [];
  const api = new Api({
    fetch: (async (url: string) => {
      calls.push(url);
      const next = replies.length > 1 ? replies.shift() : replies[0];
      if (next instanceof Error) throw next;
      return new Response(JSON.stringify(next), { status: 200 });
    }) as unknown as typeof fetch,
  });
  return { api, calls };
}

const accepted = { intentId: "01JABCDEFGHJKMNPQRSTVWXYZ0", seq: 7 };
const committed = {
  status: "committed",
  seq: 7,
  committedCheckpoint: { treeSize: 9, cosignatures: [{}, {}, {}] },
};

afterEach(() => {
  vi.useRealTimers();
});

describe("intent tracking (step 5.2)", () => {
  it("resolves when the intent commits, with its cosignature count", async () => {
    const { api, calls } = scriptedApi([
      { status: "pending", seq: 7 },
      new Error("blip"),
      committed,
    ]);
    const outcome = await trackIntent(api, accepted, { pollMs: 5, timeoutMs: 2_000 });
    expect(outcome).toEqual({ status: "committed", seq: 7, treeSize: 9, cosignatures: 3 });
    expect(calls[0]).toBe(`/v1/intents/${accepted.intentId}`);
  });

  it("reports a rejection with the witnesses' code", async () => {
    const { api } = scriptedApi([{ status: "rejected", rejectCode: "insufficient-funds" }]);
    expect(await trackIntent(api, accepted, { pollMs: 5 })).toEqual({
      status: "rejected",
      code: "insufficient-funds",
    });
  });

  it("gives up after the timeout but says it may still commit", async () => {
    vi.useFakeTimers();
    const { api } = scriptedApi([{ status: "pending", seq: 7 }]);
    const p = trackIntent(api, accepted, { pollMs: 1_000, timeoutMs: 30_000 });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await p).toEqual({ status: "timeout", seq: 7 });
  });

  it("checks at once when an event names the intent", async () => {
    let fire: (e: { type: string; intentId?: string }) => void = () => undefined;
    const unsubscribe = vi.fn();
    const events: EventFeed = {
      subscribe(listener) {
        fire = listener;
        return unsubscribe;
      },
    };
    const { api, calls } = scriptedApi([{ status: "pending", seq: 7 }, committed]);
    const p = trackIntent(api, accepted, { pollMs: 60_000, timeoutMs: 60_000, events });
    await vi.waitFor(() => {
      expect(calls).toHaveLength(1);
    });
    fire({ type: "intent.committed", intentId: "someone-else" });
    fire({ type: "intent.committed", intentId: accepted.intentId });
    expect((await p).status).toBe("committed");
    expect(calls).toHaveLength(2);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("stops when aborted", async () => {
    const { api } = scriptedApi([{ status: "pending", seq: 7 }]);
    const ctl = new AbortController();
    const p = trackIntent(api, accepted, { pollMs: 60_000, signal: ctl.signal });
    ctl.abort();
    expect(await p).toEqual({ status: "timeout", seq: 7 });
  });
});
