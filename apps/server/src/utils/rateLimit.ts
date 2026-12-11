/**
 * Simple sliding-window rate limiter with periodic GC.
 *
 * In-memory only — not suitable for multi-instance deployments. For a
 * horizontally-scaled setup, swap the backing Map for a shared store
 * (Redis INCR+TTL keys or upstash/rate-limit).
 */

interface RateLimiterOptions {
  /** Minimum milliseconds allowed between successive events per key. */
  intervalMs: number;
  /** Optional: GC sweep interval. Defaults to 5 min. */
  sweepMs?: number;
  /** Optional: entries older than this are purged on sweep. Defaults to 30 min. */
  maxIdleMs?: number;
}

export class RateLimiter {
  private lastSeen = new Map<string, number>();
  private readonly intervalMs: number;
  private readonly maxIdleMs: number;
  private sweepHandle: NodeJS.Timeout | null = null;

  constructor(opts: RateLimiterOptions) {
    this.intervalMs = opts.intervalMs;
    this.maxIdleMs = opts.maxIdleMs ?? 30 * 60 * 1000;
    const sweepMs = opts.sweepMs ?? 5 * 60 * 1000;
    // `unref` so the sweep timer does not hold the process open.
    this.sweepHandle = setInterval(() => this.sweep(), sweepMs);
    this.sweepHandle?.unref?.();
  }

  /**
   * Returns true if the event is allowed (respected the interval),
   * false if it should be dropped.
   */
  tryConsume(key: string, now: number = Date.now()): boolean {
    const last = this.lastSeen.get(key) ?? 0;
    if (now - last < this.intervalMs) return false;
    this.lastSeen.set(key, now);
    return true;
  }

  /** Call on disconnect to free the slot immediately. */
  forget(key: string): void {
    this.lastSeen.delete(key);
  }

  /** Purges entries that have been idle longer than maxIdleMs. */
  sweep(now: number = Date.now()): number {
    let purged = 0;
    for (const [key, ts] of this.lastSeen) {
      if (now - ts > this.maxIdleMs) {
        this.lastSeen.delete(key);
        purged++;
      }
    }
    return purged;
  }

  /** Exposed for tests / metrics. */
  size(): number {
    return this.lastSeen.size;
  }

  /** Stop the sweeper. Call when shutting the process down in tests. */
  dispose(): void {
    if (this.sweepHandle) {
      clearInterval(this.sweepHandle);
      this.sweepHandle = null;
    }
    this.lastSeen.clear();
  }
}

interface TokenBucketOptions {
  /** Most events allowed back to back (bucket size). */
  burst: number;
  /** Tokens added back per second. */
  perSecond: number;
  /** Optional: GC sweep interval. Defaults to 5 min. */
  sweepMs?: number;
  /** Optional: entries idle longer than this are purged on sweep. Defaults to 30 min. */
  maxIdleMs?: number;
}

/**
 * Token-bucket limiter: allows short bursts (a quick redo, fast taps) while
 * capping the sustained rate. Same in-memory caveats as RateLimiter.
 */
export class TokenBucketLimiter {
  private buckets = new Map<string, { tokens: number; updated: number }>();
  private readonly burst: number;
  private readonly perMs: number;
  private readonly maxIdleMs: number;
  private sweepHandle: NodeJS.Timeout | null = null;

  constructor(opts: TokenBucketOptions) {
    this.burst = opts.burst;
    this.perMs = opts.perSecond / 1000;
    this.maxIdleMs = opts.maxIdleMs ?? 30 * 60 * 1000;
    const sweepMs = opts.sweepMs ?? 5 * 60 * 1000;
    this.sweepHandle = setInterval(() => this.sweep(), sweepMs);
    this.sweepHandle?.unref?.();
  }

  /** Returns true if the event is allowed, false if it should be dropped. */
  tryConsume(key: string, now: number = Date.now()): boolean {
    const b = this.buckets.get(key) ?? { tokens: this.burst, updated: now };
    const elapsed = Math.max(0, now - b.updated);
    b.tokens = Math.min(this.burst, b.tokens + elapsed * this.perMs);
    b.updated = now;
    this.buckets.set(key, b);
    if (b.tokens < 1) return false;
    b.tokens -= 1;
    return true;
  }

  forget(key: string): void {
    this.buckets.delete(key);
  }

  sweep(now: number = Date.now()): number {
    let purged = 0;
    for (const [key, b] of this.buckets) {
      if (now - b.updated > this.maxIdleMs) {
        this.buckets.delete(key);
        purged++;
      }
    }
    return purged;
  }

  size(): number {
    return this.buckets.size;
  }

  dispose(): void {
    if (this.sweepHandle) {
      clearInterval(this.sweepHandle);
      this.sweepHandle = null;
    }
    this.buckets.clear();
  }
}
