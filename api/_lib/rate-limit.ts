/**
 * Per-instance best-effort fixed-window limiter. Counters are not shared
 * across Vercel instances and cannot guarantee a global request quota.
 *
 * Scope is deliberately coarse: one window per identity (owner session, MCP
 * client, or anonymous IP). The goal is to keep a runaway client or a leaked
 * token from burning the Apps Script quota, not to meter per user precisely.
 */
export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  /** Seconds until the current window resets. */
  retryAfterSeconds: number;
};

type Bucket = { count: number; resetAt: number };

export type RateLimiter = {
  check(key: string, now: number, max: number, windowMs: number): RateLimitResult;
  reset(): void;
  size(): number;
};

export function createRateLimiter(maxBuckets = 5000): RateLimiter {
  if (!Number.isSafeInteger(maxBuckets) || maxBuckets < 1) throw new RangeError('maxBuckets must be a positive integer');
  const buckets = new Map<string, Bucket>();

  /**
   * Reclaim expired buckets, then enforce the cap.
   *
   * The cap is a real bound, not just a trigger. An unauthenticated caller
   * controls the key (their address), so without a hard ceiling a flood of
   * distinct keys grows this map until the process dies. When the cap is reached
   * the bucket whose window expires soonest is dropped: it is the cheapest to
   * lose, and the identity simply starts a fresh window.
   */
  const sweep = (now: number): void => {
    if (buckets.size < maxBuckets) return;
    for (const [key, bucket] of buckets) {
      if (bucket.resetAt <= now) buckets.delete(key);
    }
    while (buckets.size >= maxBuckets) {
      let oldestKey = '';
      let oldestReset = Number.POSITIVE_INFINITY;
      for (const [key, bucket] of buckets) {
        if (bucket.resetAt < oldestReset) {
          oldestReset = bucket.resetAt;
          oldestKey = key;
        }
      }
      if (!oldestKey) return;
      buckets.delete(oldestKey);
    }
  };

  return {
    check(key, now, max, windowMs) {
      if (key.length > 256) key = 'oversized-key';
      const existing = buckets.get(key);
      if (!existing || existing.resetAt <= now) {
        if (!existing) sweep(now);
        buckets.set(key, { count: 1, resetAt: now + windowMs });
        return { allowed: true, remaining: Math.max(0, max - 1), retryAfterSeconds: 0 };
      }
      existing.count += 1;
      if (existing.count > max) {
        return {
          allowed: false,
          remaining: 0,
          retryAfterSeconds: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)),
        };
      }
      return { allowed: true, remaining: Math.max(0, max - existing.count), retryAfterSeconds: 0 };
    },
    reset() {
      buckets.clear();
    },
    size() {
      return buckets.size;
    },
  };
}

export const sharedRateLimiter = createRateLimiter();
/** Untrusted addresses cannot evict authenticated users' buckets. */
export const anonymousRateLimiter = createRateLimiter(1000);
