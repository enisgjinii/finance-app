/**
 * The durable write queue.
 *
 * A financial write must survive the app being killed mid-request. Each entry
 * stores the idempotency key minted when the user acted, so a replay after a
 * crash either finds the original write or creates it exactly once — never
 * twice. Entries are replayed in insertion order for the same reason
 * `expectedSyncVersion` exists: order is part of correctness, not preference.
 */
import * as SQLite from 'expo-sqlite';
import { openDatabase } from './cache.ts';

const QUEUE_TABLE = 'write_queue';

export type QueuedRow = {
  id: number;
  action: string;
  /** Dotted client path captured at submit time, e.g. `transactions.update`. */
  call: string;
  /** Positional arguments captured at submit time; the id lives here. */
  args: unknown[];
  body: Record<string, unknown>;
  idempotencyKey: string;
  attempts: number;
  lastError: string | null;
  createdAt: string;
};

export type QueueEntry = Omit<QueuedRow, 'id' | 'attempts' | 'lastError' | 'createdAt'>;

let ready: Promise<void> | null = null;

/** Create the queue table on first use. */
function ensureQueue(): Promise<void> {
  if (!ready) {
    ready = (async () => {
      const db = await openDatabase();
      await db.execAsync(`CREATE TABLE IF NOT EXISTS ${QUEUE_TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        action TEXT NOT NULL,
        call TEXT NOT NULL,
        args TEXT NOT NULL,
        body TEXT NOT NULL,
        idempotencyKey TEXT NOT NULL UNIQUE,
        attempts INTEGER NOT NULL DEFAULT 0,
        lastError TEXT,
        createdAt TEXT NOT NULL
      );`);
      // Replay order is insertion order; a compound index keeps it O(1).
      await db.execAsync(`CREATE INDEX IF NOT EXISTS ${QUEUE_TABLE}_order ON ${QUEUE_TABLE}(id);`);
    })();
  }
  return ready;
}

export async function enqueue(entry: QueueEntry): Promise<number> {
  await ensureQueue();
  const db = await openDatabase();
  const result = await db.runAsync(
    `INSERT OR IGNORE INTO ${QUEUE_TABLE} (action, call, args, body, idempotencyKey, createdAt) VALUES (?, ?, ?, ?, ?, ?)`,
    entry.action,
    entry.call,
    JSON.stringify(entry.args),
    JSON.stringify(entry.body),
    entry.idempotencyKey,
    new Date().toISOString(),
  );
  return result.lastInsertRowId;
}

export async function listQueued(): Promise<QueuedRow[]> {
  await ensureQueue();
  const db = await openDatabase();
  const rows = await db.getAllAsync<{ id: number; action: string; call: string; args: string; body: string; idempotencyKey: string; attempts: number; lastError: string | null; createdAt: string }>(
    `SELECT id, action, call, args, body, idempotencyKey, attempts, lastError, createdAt FROM ${QUEUE_TABLE} ORDER BY id ASC`,
  );
  return rows.map((row) => {
    // A row we cannot parse is a bug, not data. Keep it visible in the queue so
    // the owner sees that something is stuck rather than it vanishing; the drain
    // will then drop it as a permanent failure instead of looping on it.
    const parse = (raw: string, fallback: unknown): unknown => {
      try {
        return JSON.parse(raw);
      } catch {
        return fallback;
      }
    };
    return {
      ...row,
      args: parse(row.args, []) as unknown[],
      body: parse(row.body, {}) as Record<string, unknown>,
    };
  });
}

export async function markAttempt(id: number): Promise<void> {
  await ensureQueue();
  const db = await openDatabase();
  await db.runAsync(`UPDATE ${QUEUE_TABLE} SET attempts = attempts + 1, lastError = NULL WHERE id = ?`, id);
}

export async function markFailed(id: number, error: string): Promise<void> {
  await ensureQueue();
  const db = await openDatabase();
  await db.runAsync(`UPDATE ${QUEUE_TABLE} SET lastError = ? WHERE id = ?`, error.slice(0, 200), id);
}

export async function remove(id: number): Promise<void> {
  await ensureQueue();
  const db = await openDatabase();
  await db.runAsync(`DELETE FROM ${QUEUE_TABLE} WHERE id = ?`, id);
}

export async function queueSize(): Promise<number> {
  await ensureQueue();
  const db = await openDatabase();
  const row = await db.getFirstAsync<{ count: number }>(`SELECT COUNT(*) AS count FROM ${QUEUE_TABLE}`);
  return row?.count ?? 0;
}
