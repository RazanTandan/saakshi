/**
 * Who may read a witness, and how often (Spec 03 §9): a per-IP limit on the public reads, and the
 * operator token that a standalone witness asks for on its dashboard endpoints.
 */
import { createHash, timingSafeEqual } from "node:crypto";

export const DEFAULT_READ_LIMIT_PER_IP = 60;
const WINDOW_MS = 60_000;
const MAX_TRACKED = 10_000;

/** Fixed one-minute windows in memory: one process serves a witness, and idle ones do no work. */
export class ReadLimiter {
  private readonly limit: number;
  private readonly clock: () => number;
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(limit: number, clock: () => number = Date.now) {
    this.limit = limit;
    this.clock = clock;
  }

  /** Counts a read. Null when it is allowed, else the whole seconds until the window ends. */
  hit(ip: string): number | null {
    const now = this.clock();
    if (this.hits.size > MAX_TRACKED) {
      for (const [k, h] of this.hits) if (now - h.start >= WINDOW_MS) this.hits.delete(k);
    }
    const h = this.hits.get(ip);
    if (h === undefined || now - h.start >= WINDOW_MS) {
      this.hits.set(ip, { start: now, count: 1 });
      return null;
    }
    h.count++;
    return h.count <= this.limit
      ? null
      : Math.max(1, Math.ceil((h.start + WINDOW_MS - now) / 1000));
  }
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/** Constant-time check of `Authorization: Bearer <token>`. */
export function bearerMatches(header: string | undefined, token: string): boolean {
  const given = /^Bearer (\S+)$/i.exec(header ?? "")?.[1];
  return given !== undefined && timingSafeEqual(digest(given), digest(token));
}
