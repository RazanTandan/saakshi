/**
 * How the sequencer talks to a witness: over HTTP in the separated stack, or by direct call
 * when the witnesses are co-hosted in the same process (ADR-0007).
 */
import type { Witness } from "@saakshi/witness";

export interface WitnessReply {
  status: number;
  body: Record<string, unknown>;
}

export interface WitnessClient {
  readonly id: string;
  submit(batch: unknown): Promise<WitnessReply>;
  committed(checkpoint: unknown): Promise<WitnessReply>;
  state(): Promise<Record<string, unknown>>;
}

/** Direct calls into an in-process witness. JSON round-trips so nothing is shared by reference. */
export function localWitnessClient(witness: Witness): WitnessClient {
  const copy = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
  return {
    id: witness.id,
    submit: async (batch) => witness.submit(copy(batch)),
    committed: async (cp) => witness.receiveCommitted(copy(cp)),
    state: async () => witness.getState(),
  };
}

export function httpWitnessClient(
  id: string,
  baseUrl: string,
  opts: { timeoutMs?: number; fetch?: typeof fetch } = {},
): WitnessClient {
  const timeoutMs = opts.timeoutMs ?? 5000;
  const doFetch = opts.fetch ?? fetch;
  const base = baseUrl.replace(/\/$/, "");
  async function call(method: "GET" | "POST", path: string, body?: unknown): Promise<WitnessReply> {
    const res = await doFetch(`${base}${path}`, {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? null : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed: unknown = await res.json().catch(() => ({}));
    return {
      status: res.status,
      body:
        typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {},
    };
  }
  return {
    id,
    submit: (batch) => call("POST", "/v1/checkpoints", batch),
    committed: (cp) => call("POST", "/v1/committed", cp),
    state: async () => {
      const r = await call("GET", "/v1/state");
      if (r.status !== 200) throw new Error(`state: HTTP ${String(r.status)}`);
      return r.body;
    },
  };
}
