export type KeyValueCache = {
  get(key: string): string | null;
  put(key: string, value: string, ttlSeconds: number): void;
};

/**
 * In-process TTL cache for the gateway (Vercel containers / vite dev are both
 * plain Node — Apps Script's CacheService does NOT exist there, which is why
 * the finance responses were never cached until now).
 */
export function createMemoryCache(maxEntries = 200): KeyValueCache {
  const map = new Map<string, { value: string; expiresAt: number }>();
  return {
    get(key) {
      const hit = map.get(key);
      if (!hit) return null;
      if (Date.now() > hit.expiresAt) {
        map.delete(key);
        return null;
      }
      return hit.value;
    },
    put(key, value, ttlSeconds) {
      map.set(key, { value, expiresAt: Date.now() + ttlSeconds * 1000 });
      if (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
      }
    },
  };
}

export const sharedCache = createMemoryCache();

const inFlight = new Map<string, Promise<unknown>>();

/** Coalesce concurrent identical upstream calls into one (per container). */
export function dedup<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const promise = run().finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}
