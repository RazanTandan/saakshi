import { describe, expect, it, vi } from "vitest";
import { EventHub } from "../src/lib/events.ts";

class FakeSource {
  readonly handlers = new Map<string, (e: MessageEvent<string>) => void>();
  closed = false;
  addEventListener(type: string, h: (e: MessageEvent<string>) => void) {
    this.handlers.set(type, h);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data: string) {
    this.handlers.get(type)?.({ data } as MessageEvent<string>);
  }
}

describe("event hub (step 5.2)", () => {
  it("opens one stream lazily and fans events out", () => {
    const sources: FakeSource[] = [];
    const hub = new EventHub("/v1/events", () => {
      const s = new FakeSource();
      sources.push(s);
      return s as unknown as EventSource;
    });
    expect(sources).toHaveLength(0);
    const a = vi.fn();
    const b = vi.fn();
    const offA = hub.subscribe(a);
    hub.subscribe(b);
    expect(sources).toHaveLength(1);
    sources[0]?.emit(
      "intent.committed",
      JSON.stringify({ type: "intent.committed", intentId: "x" }),
    );
    sources[0]?.emit("proposal.updated", "not json");
    expect(a).toHaveBeenCalledWith({ type: "intent.committed", intentId: "x" });
    expect(b).toHaveBeenCalledTimes(1);
    offA();
    sources[0]?.emit("witness.status", JSON.stringify({ type: "witness.status" }));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    hub.close();
    expect(sources[0]?.closed).toBe(true);
  });
});
