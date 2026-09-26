/**
 * Offline-first data access.
 *
 * Reads go to the network when possible and fall back to SQLite when they cannot
 * — the app must render the last known state on a cold start with no signal.
 *
 * Writes are queued, never dropped and never auto-retried blindly. A queued
 * write carries the idempotency key it was created with, so replaying it after a
 * crash cannot create a second record. That is the whole reason the key is
 * minted when the user acts and stored with the queued row, not at send time.
 */
import { FinanceApiError, isFinanceApiError } from '@finance/sheets-client';
import { isOfflineError } from './drain.ts';
import { finance } from '../api/finance.ts';
import { newIdempotencyKey } from '../api/client.ts';
import { API_CONFIG } from '../api/config.ts';
import { clearCache, readCache, writeCache, type CacheSegment, type CachedRead } from '../storage/cache.ts';
import { enqueue, listQueued, markAttempt, markFailed, remove, type QueuedRow } from '../storage/queue.ts';
import { decideDrain } from './drain.ts';
import type { WriteActionKey } from '@finance/validation';

export { finance };

/** A read that may be served from cache. */
export type OfflineRead<T> = {
  data: T;
  /** True when the payload came from SQLite rather than the gateway. */
  fromCache: boolean;
  /** When the underlying payload was fetched, or `null` if unknown. */
  syncedAt: string | null;
};

export class OfflineError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'OfflineError';
    this.code = code;
  }
}

/** Network-level failure, as opposed to a typed rejection from the gateway. */
export const isConnectivityFailure = (error: unknown): boolean => {
  if (isFinanceApiError(error)) return error.code === 'network' || error.code === 'timeout';
  return isOfflineError(error, () => false);
};

const toOfflineError = (error: unknown): OfflineError => {
  if (isFinanceApiError(error)) return new OfflineError(error.code, error.message);
  return new OfflineError('network', 'The gateway could not be reached.');
};

/**
 * Fetch a read, cache it, and fall back to the cache when the network is out.
 *
 * `forceRefresh` skips the cache but still writes the result back, so a pull to
 * refresh can never leave the cache older than the screen.
 */
export async function readOffline<T>(segment: CacheSegment, fetcher: () => Promise<T>, options: { forceRefresh?: boolean } = {}): Promise<OfflineRead<T>> {
  if (!API_CONFIG.configured) {
    const cached = await readCache<T>(segment);
    if (cached) return { data: cached.data, fromCache: true, syncedAt: cached.syncedAt };
    throw new OfflineError('config_missing', API_CONFIG.problem ?? 'The API URL is not configured.');
  }

  if (!options.forceRefresh) {
    const cached = await readCache<T>(segment);
    // Serve the cache immediately, then refresh in the background. The caller
    // gets data now and the next render gets the fresh copy.
    if (cached) {
      void refreshInBackground(segment, fetcher);
      return { data: cached.data, fromCache: true, syncedAt: cached.syncedAt };
    }
  }

  try {
    const data = await fetcher();
    const written = await writeCache(segment, data);
    return { data, fromCache: false, syncedAt: written.syncedAt };
  } catch (error) {
    const cached = await readCache<T>(segment);
    if (cached) return { data: cached.data, fromCache: true, syncedAt: cached.syncedAt };
    throw toOfflineError(error);
  }
}

/** A background refresh must never surface as an unhandled rejection. */
function refreshInBackground(segment: CacheSegment, fetcher: () => Promise<unknown>): void {
  void (async () => {
    try {
      await writeCache(segment, await fetcher());
    } catch {
      // Offline, or the gateway is down. The cache stays as it was.
    }
  })();
}

/** Read segments whose contents depend on a given write action. */
const INVALIDATED_BY_WRITE: Record<string, CacheSegment[]> = {
  'transactions:create': ['dashboard', 'overview', 'transactions', 'analytics', 'forecast', 'budget', 'search', 'audit'],
  'transactions:update': ['dashboard', 'overview', 'transactions', 'analytics', 'forecast', 'budget', 'search', 'audit'],
  'transactions:void': ['dashboard', 'overview', 'transactions', 'analytics', 'forecast', 'budget', 'search', 'audit'],
  'transactions:attach': ['transactions', 'audit'],
  'transactions:detach': ['transactions', 'audit'],
  'pending:create': ['dashboard', 'overview', 'pending', 'analytics', 'forecast', 'transactions', 'audit'],
  'pending:update': ['dashboard', 'overview', 'pending', 'analytics', 'forecast', 'transactions', 'audit'],
  'pending:mark-paid': ['dashboard', 'overview', 'pending', 'analytics', 'forecast', 'transactions', 'audit'],
  'pending:cancel': ['dashboard', 'overview', 'pending', 'analytics', 'forecast', 'audit'],
  'debts:create': ['dashboard', 'overview', 'debts', 'analytics', 'forecast', 'audit'],
  'debts:update': ['dashboard', 'overview', 'debts', 'analytics', 'forecast', 'audit'],
  'debts:payment': ['dashboard', 'overview', 'debts', 'analytics', 'forecast', 'transactions', 'audit'],
  'debts:close': ['dashboard', 'overview', 'debts', 'analytics', 'forecast', 'audit'],
  'budget:update': ['budget', 'dashboard', 'overview', 'analytics', 'carGoal', 'audit'],
  'car-goal:update': ['carGoal', 'dashboard', 'overview', 'audit'],
  'clients:create': ['clients', 'invoices', 'search', 'audit'],
  'clients:update': ['clients', 'invoices', 'search', 'audit'],
  'invoices:create': ['invoices', 'dashboard', 'overview', 'analytics', 'forecast', 'clients', 'search', 'audit'],
  'invoices:update': ['invoices', 'dashboard', 'overview', 'analytics', 'forecast', 'search', 'audit'],
  'invoices:payment': ['invoices', 'dashboard', 'overview', 'analytics', 'forecast', 'transactions', 'audit'],
  'invoices:cancel': ['invoices', 'dashboard', 'overview', 'audit'],
  'invoices:duplicate': ['invoices', 'dashboard', 'overview', 'audit'],
  'recurring:create': ['recurring', 'dashboard', 'overview', 'forecast', 'audit'],
  'recurring:update': ['recurring', 'dashboard', 'overview', 'forecast', 'audit'],
  'settings:update': ['settings', 'invoices', 'carGoal', 'audit'],
  'workbook:setup': ['dashboard', 'accounts', 'settings'],
};

/** Drop every read a write action made stale. */
export async function invalidateAfterWrite(action: string): Promise<void> {
  const segments = INVALIDATED_BY_WRITE[action] ?? [];
  for (const segment of segments) await clearCache(segment);
}

/**
 * A write, described well enough to be replayed later.
 *
 * `call` is stored as data, not as a closure: a queued write has to survive a
 * process restart, and a function cannot. `args` is captured at submit time so a
 * replay addresses the same entity with the same body — reconstructing the call
 * from the action name at replay time is how an update ends up posted without its
 * id.
 */
export type PendingWrite = {
  action: WriteActionKey;
  /** Dotted path on the client, e.g. `transactions.update`. */
  call: string;
  /** Positional arguments, JSON-safe. */
  args: unknown[];
  body: Record<string, unknown>;
};

/**
 * Send a write, or queue it when the device is offline.
 *
 * Returns `{ queued: true }` when the write could not leave the device. The
 * caller shows "queued" — never "saved" — because the ledger has not changed
 * yet. A typed rejection from the gateway is never queued: the request was
 * understood and refused, and replaying it would fail identically.
 */
export async function writeOffline<T>(write: PendingWrite, send: () => Promise<T>): Promise<{ queued: boolean; result?: T; idempotencyKey: string }> {
  const idempotencyKey = typeof write.body.idempotencyKey === 'string' && write.body.idempotencyKey ? write.body.idempotencyKey : newIdempotencyKey('mobile');
  const body = { ...write.body, idempotencyKey };

  if (!API_CONFIG.configured) {
    await enqueue({ action: write.action, call: write.call, args: write.args, body, idempotencyKey });
    return { queued: true, idempotencyKey };
  }

  try {
    const result = await send();
    await invalidateAfterWrite(write.action);
    return { queued: false, result, idempotencyKey };
  } catch (error) {
    if (isConnectivityFailure(error)) {
      await enqueue({ action: write.action, call: write.call, args: write.args, body, idempotencyKey });
      return { queued: true, idempotencyKey };
    }
    throw toOfflineError(error);
  }
}

/**
 * Drain the write queue, oldest first.
 *
 * Ordering is correctness, not preference: two queued writes to the same record
 * must not be reordered, or the second would be refused on a stale
 * `expectedSyncVersion`. The first connectivity loss halts the drain so the rest
 * keep their order.
 */
export async function flushQueue(): Promise<{ sent: number; failed: number; remaining: number }> {
  const pending = await listQueued();
  let sent = 0;
  let failed = 0;

  for (const item of pending) {
    await markAttempt(item.id);
    let code: string | null = null;
    try {
      await sendQueued(item);
    } catch (error) {
      code = isConnectivityFailure(error) ? 'offline' : isFinanceApiError(error) ? error.code : 'unknown';
    }

    const decision = decideDrain(code);
    if (decision === 'halt') {
      await markFailed(item.id, 'offline');
      break;
    }
    await markFailed(item.id, code ?? 'none');
    await remove(item.id);
    if (decision === 'dropped') {
      failed += 1;
      continue;
    }
    await invalidateAfterWrite(item.action);
    sent += 1;
  }

  return { sent, failed, remaining: (await listQueued()).length };
}

/**
 * Replay one queued write using the call and arguments captured at submit time.
 * The body still carries the original idempotency key, so the server recognises a
 * replay of a write it has already applied.
 */
async function sendQueued(item: QueuedRow): Promise<unknown> {
  const path = item.call.split('.');
  const [resourceName, operation] = path;
  if (!resourceName || !operation) throw new OfflineError('invalid_action', `Malformed queued call "${item.call}".`);
  const resource = (finance as unknown as Record<string, Record<string, (...args: unknown[]) => Promise<unknown>> | undefined>)[resourceName];
  const handler = resource?.[operation];
  if (typeof handler !== 'function') throw new OfflineError('invalid_action', `No client method for ${item.call}.`);
  // Arguments were serialised at submit time; restore the plain objects.
  const args = item.args.map((arg) => (arg !== null && typeof arg === 'object' ? JSON.parse(JSON.stringify(arg)) : arg));
  return handler(...args);
}

export { FinanceApiError };
export type { CacheSegment, CachedRead };
