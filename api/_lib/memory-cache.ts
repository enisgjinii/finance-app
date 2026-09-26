export type KeyValueCache = {
  get(key: string): string | null;
  put(key: string, value: string, ttlSeconds: number): void;
  /** Drop every key that starts with one of the given prefixes. */
  invalidate(prefixes: string[]): number;
  reset(): void;
  size(): number;
};

/**
 * In-process TTL cache for the gateway (Vercel containers and the Vite dev
 * middleware are both plain Node — Apps Script's CacheService does NOT exist
 * there, which is why the finance responses were never cached until now).
 */
export function createMemoryCache(maxEntries = 500): KeyValueCache {
  const map = new Map<string, { value: string; expiresAt: number }>();

  const evict = (): void => {
    if (map.size <= maxEntries) return;
    const now = Date.now();
    for (const [key, entry] of map) {
      if (entry.expiresAt <= now) map.delete(key);
    }
    // Still over budget: drop oldest-inserted entries (Map preserves order).
    while (map.size > maxEntries) {
      const oldest = map.keys().next().value;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  };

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
      evict();
    },
    invalidate(prefixes) {
      let removed = 0;
      for (const key of [...map.keys()]) {
        if (prefixes.some((prefix) => key.startsWith(prefix))) {
          map.delete(key);
          removed += 1;
        }
      }
      return removed;
    },
    reset() {
      map.clear();
    },
    size() {
      return map.size;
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

/** Canonical cache-key prefixes. Every read caches under `<segment>:<params>`. */
export const cacheKey = (segment: string, query: Record<string, string>): string => {
  // Sort the params so `?a=1&b=2` and `?b=2&a=1` share one entry.
  const entries = Object.entries(query)
    .filter(([key]) => key !== 'action' && key !== 'token')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `${segment}:${JSON.stringify(entries)}`;
};
