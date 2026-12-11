import { describe, it, expect, afterEach } from 'vitest';
import { RateLimiter, TokenBucketLimiter } from './rateLimit';

const limiters: RateLimiter[] = [];
function make(opts: { intervalMs: number; maxIdleMs?: number }) {
  const l = new RateLimiter(opts);
  limiters.push(l);
  return l;
}

afterEach(() => {
  while (limiters.length) limiters.pop()!.dispose();
});

describe('RateLimiter', () => {
  it('allows first event and blocks immediate follow-up', () => {
    const l = make({ intervalMs: 100 });
    expect(l.tryConsume('a', 1000)).toBe(true);
    expect(l.tryConsume('a', 1050)).toBe(false);
    expect(l.tryConsume('a', 1100)).toBe(true);
  });

  it('tracks keys independently', () => {
    const l = make({ intervalMs: 100 });
    expect(l.tryConsume('a', 1000)).toBe(true);
    expect(l.tryConsume('b', 1000)).toBe(true);
    expect(l.tryConsume('a', 1050)).toBe(false);
    expect(l.tryConsume('b', 1050)).toBe(false);
  });

  it('forget() frees the slot', () => {
    const l = make({ intervalMs: 100 });
    l.tryConsume('a', 1000);
    l.forget('a');
    expect(l.tryConsume('a', 1001)).toBe(true);
  });

  it('sweep() purges idle entries', () => {
    const l = make({ intervalMs: 100, maxIdleMs: 500 });
    l.tryConsume('a', 1000);
    l.tryConsume('b', 2000);
    expect(l.size()).toBe(2);
    // At t=2400: a is 1400ms idle (> 500 → purged), b is 400ms idle (kept)
    const purged = l.sweep(2400);
    expect(purged).toBe(1);
    expect(l.size()).toBe(1);
  });
});

describe('TokenBucketLimiter', () => {
  const buckets: TokenBucketLimiter[] = [];
  afterEach(() => {
    while (buckets.length) buckets.pop()!.dispose();
  });
  function bucket(burst: number, perSecond: number) {
    const b = new TokenBucketLimiter({ burst, perSecond });
    buckets.push(b);
    return b;
  }

  it('allows a burst, then blocks until tokens refill', () => {
    const b = bucket(3, 10);
    expect(b.tryConsume('a', 1000)).toBe(true);
    expect(b.tryConsume('a', 1000)).toBe(true);
    expect(b.tryConsume('a', 1000)).toBe(true);
    expect(b.tryConsume('a', 1000)).toBe(false);
    // 10/s -> one token back after 100ms
    expect(b.tryConsume('a', 1100)).toBe(true);
    expect(b.tryConsume('a', 1100)).toBe(false);
  });

  it('never refills past the burst size', () => {
    const b = bucket(2, 10);
    b.tryConsume('a', 0);
    expect(b.tryConsume('a', 60_000)).toBe(true);
    expect(b.tryConsume('a', 60_000)).toBe(true);
    expect(b.tryConsume('a', 60_000)).toBe(false);
  });

  it('keeps keys independent and frees them on forget/sweep', () => {
    const b = bucket(1, 1);
    expect(b.tryConsume('a', 0)).toBe(true);
    expect(b.tryConsume('b', 0)).toBe(true);
    expect(b.tryConsume('a', 0)).toBe(false);
    b.forget('a');
    expect(b.tryConsume('a', 0)).toBe(true);
    expect(b.sweep(60 * 60 * 1000)).toBe(2);
    expect(b.size()).toBe(0);
  });
});
