/**
 * Fixed-window rate limiter kept in memory. One process serves the API (ADR-0007), so a shared
 * store is not needed. Windows are swept lazily, so idle servers do no work.
 */
export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly clock: () => number;
  private readonly hits = new Map<string, { start: number; count: number }>();

  constructor(limit: number, windowMs: number, clock: () => number = Date.now) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.clock = clock;
  }

  /** Counts a hit; false when the key is over its limit for the current window. */
  hit(key: string): boolean {
    const now = this.clock();
    if (this.hits.size > 10_000) this.sweep(now);
    const h = this.hits.get(key);
    if (h === undefined || now - h.start >= this.windowMs) {
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    h.count++;
    return h.count <= this.limit;
  }

  /** Whole seconds until the key's current window ends (for the Retry-After header). */
  retryAfterSec(key: string): number {
    const h = this.hits.get(key);
    if (h === undefined) return 0;
    return Math.max(1, Math.ceil((h.start + this.windowMs - this.clock()) / 1000));
  }

  private sweep(now: number): void {
    for (const [k, h] of this.hits) if (now - h.start >= this.windowMs) this.hits.delete(k);
  }
}
