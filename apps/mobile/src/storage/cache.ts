/**
 * Offline cache.
 *
 * Every read the app shows is written to SQLite, so a cold start with no network
 * still renders the last known state instead of an error screen. The gateway is
 * the source of truth; this is a cache of it, and every row carries the
 * `syncedAt` stamp it was fetched at so the UI can say how old it is.
 *
 * Amounts are stored as the integer cents the wire contract uses. Converting to
 * a float for storage is how a cache starts disagreeing with the ledger.
 */
import * as SQLite from 'expo-sqlite';

/** Bump when the shape changes; `migrate` drops and rebuilds. */
const SCHEMA_VERSION = 1;

type Row = Record<string, unknown>;

let database: SQLite.SQLiteDatabase | null = null;
let ready: Promise<SQLite.SQLiteDatabase> | null = null;

const CACHE_TABLES = [
  'dashboard',
  'transactions',
  'accounts',
  'pending',
  'debts',
  'budget',
  'carGoal',
  'clients',
  'invoices',
  'recurring',
  'settings',
  'analytics',
  'forecast',
  'search',
  'audit',
  'health',
  'overview',
] as const;

export type CacheSegment = (typeof CACHE_TABLES)[number];

export type CachedRead<T = unknown> = {
  /** The validated payload exactly as the client returned it. */
  data: T;
  /** ISO timestamp of the fetch this payload came from. */
  syncedAt: string;
  /** Set when the payload is being served while a refresh is in flight. */
  stale: boolean;
};

/** Open (and migrate) the cache once per process. */
export function openDatabase(): Promise<SQLite.SQLiteDatabase> {
  if (database) return Promise.resolve(database);
  if (ready) return ready;
  ready = (async () => {
    const db = await SQLite.openDatabaseAsync('finance-cache.db');
    await db.execAsync('PRAGMA journal_mode = WAL;');
    await db.execAsync(`CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
    const version = await db.getFirstAsync<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'schemaVersion');
    if (version?.value !== String(SCHEMA_VERSION)) {
      // A shape change invalidates every cached payload; a partial migration
      // would show a stale shape that no longer matches the wire contract.
      for (const table of CACHE_TABLES) await db.execAsync(`DROP TABLE IF EXISTS cache_${table};`);
      for (const table of CACHE_TABLES) {
        await db.execAsync(`CREATE TABLE cache_${table} (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT NOT NULL, syncedAt TEXT NOT NULL);`);
      }
      await db.runAsync('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', 'schemaVersion', String(SCHEMA_VERSION));
    }
    database = db;
    return db;
  })();
  return ready;
}

/** Only used by tests; drops the cached handle so a fresh database is opened. */
export function resetDatabaseHandle(): void {
  database = null;
  ready = null;
}

export async function readCache<T>(segment: CacheSegment): Promise<CachedRead<T> | null> {
  const db = await openDatabase();
  const row = await db.getFirstAsync<{ payload: string; syncedAt: string }>('SELECT payload, syncedAt FROM cache_' + segment + ' ORDER BY id DESC LIMIT 1');
  if (!row) return null;
  try {
    return { data: JSON.parse(row.payload) as T, syncedAt: row.syncedAt, stale: false };
  } catch {
    // A corrupt row is worse than a miss: drop it and fall back to the network.
    await clearCache(segment);
    return null;
  }
}

export async function writeCache(segment: CacheSegment, data: unknown): Promise<CachedRead<unknown>> {
  const db = await openDatabase();
  const syncedAt = new Date().toISOString();
  const payload = JSON.stringify(data ?? null);
  // One live row per segment: the cache is a snapshot, not a history.
  await db.runAsync('DELETE FROM cache_' + segment);
  await db.runAsync('INSERT INTO cache_' + segment + ' (payload, syncedAt) VALUES (?, ?)', payload, syncedAt);
  return { data, syncedAt, stale: false };
}

export async function clearCache(segment?: CacheSegment): Promise<void> {
  const db = await openDatabase();
  if (segment) {
    await db.runAsync('DELETE FROM cache_' + segment);
    return;
  }
  for (const table of CACHE_TABLES) await db.runAsync('DELETE FROM cache_' + table);
}

/** Oldest sync stamp across the cache, used for the "data is from…" banner. */
export async function oldestSyncStamp(): Promise<string | null> {
  const db = await openDatabase();
  let oldest: string | null = null;
  for (const table of CACHE_TABLES) {
    const row = await db.getFirstAsync<{ syncedAt: string }>('SELECT syncedAt FROM cache_' + table + ' ORDER BY id DESC LIMIT 1');
    if (row?.syncedAt && (oldest === null || row.syncedAt < oldest)) oldest = row.syncedAt;
  }
  return oldest;
}
