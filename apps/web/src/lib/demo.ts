/** The public demo (ADR-0017): what GET /v1/demo and POST /v1/demo/login return. */
import type { Staff } from "./types.ts";

export interface DemoPersona {
  personId: string;
  displayName: string;
  role: string;
  orgId: string;
  /** Where this persona works: "/" (staff app) or "/w/<witness>/oversight/". */
  app: string;
}

export interface DemoInfo {
  logId: string;
  timelockSec: number;
  resetsAtUtc: string;
  personas: DemoPersona[];
  cards: { fullName: string; fallbackCode: string }[];
}

export interface DemoLoginReply {
  /** Same format as a key file from `pnpm setup:local`. */
  keyFile: { keyId: string; personId: string; role: string; secretKey: string };
  app: string;
  /** Coop staff only: the new session, as POST /v1/auth/login returns it. */
  staff?: Staff;
  csrfToken?: string;
}

/**
 * The demo information from the sequencer at `base` ("" for this origin), or null when that
 * server is not the demo (404 demo-only) or cannot be reached: then no demo UI is shown.
 */
export async function fetchDemo(
  base: string,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): Promise<DemoInfo | null> {
  try {
    const res = await fetchImpl(`${base}/v1/demo`, { credentials: "same-origin" });
    return res.ok ? ((await res.json()) as DemoInfo) : null;
  } catch {
    return null;
  }
}
