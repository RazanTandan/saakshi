/**
 * One shared connection to the server-sent event stream (/v1/events) for the whole app. The
 * browser's EventSource reconnects by itself; listeners are only hints to refresh data.
 */
import type { EventFeed } from "./intents.ts";

export interface LedgerEvent {
  type: string;
  intentId?: string;
  proposalSeq?: number;
  witnessId?: string;
  status?: string;
}

const TYPES = ["intent.committed", "intent.rejected", "proposal.updated", "witness.status"];

export class EventHub implements EventFeed {
  private source: EventSource | null = null;
  private readonly listeners = new Set<(e: LedgerEvent) => void>();
  private readonly url: string;
  private readonly factory: (url: string) => EventSource;

  constructor(
    url = "/v1/events",
    factory: (url: string) => EventSource = (u) => new EventSource(u),
  ) {
    this.url = url;
    this.factory = factory;
  }

  subscribe(listener: (e: LedgerEvent) => void): () => void {
    this.listeners.add(listener);
    this.connect();
    return () => {
      this.listeners.delete(listener);
    };
  }

  private connect(): void {
    if (this.source !== null) return;
    const source = this.factory(this.url);
    const dispatch = (msg: MessageEvent<string>) => {
      let event: LedgerEvent;
      try {
        event = JSON.parse(msg.data) as LedgerEvent;
      } catch {
        return;
      }
      for (const l of this.listeners) l(event);
    };
    for (const type of TYPES) source.addEventListener(type, dispatch);
    this.source = source;
  }

  close(): void {
    this.source?.close();
    this.source = null;
  }
}
