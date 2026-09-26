import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideDrain, isOfflineError } from '../../apps/mobile/src/sync/drain.ts';
import { drainQueued } from '../../apps/mobile/src/sync/queueEngine.ts';
import { FinanceApiError } from '@finance/sheets-client';

/**
 * The queue's retry policy, tested without a device, a database or a network.
 *
 * These outcomes are the whole no-duplication guarantee. Get one wrong and a
 * queued financial write is either created twice, retried forever, or silently
 * lost.
 */
test('a successful send is recorded as sent', () => {
  assert.equal(decideDrain(null), 'sent');
});

test('a duplicate_request collision is surfaced, never replayed as a false success', () => {
  // `duplicate_request` means the idempotency key was reused for a DIFFERENT
  // payload — a collision, not a replay. Treating it as success would drop a
  // write the server never applied. A TRUE replay of the same payload is not an
  // error at all: the gateway returns it as `ok`/`replayed`, so it reaches
  // decideDrain as `null` and is recorded as sent.
  assert.equal(decideDrain('duplicate_request'), 'dropped');
});

test('losing connectivity halts the drain so later writes keep their order', () => {
  // Reordering matters: two writes to one record must not swap, or the second is
  // refused on a stale expectedSyncVersion.
  assert.equal(decideDrain('offline'), 'halt');
});

test('transient and recoverable conditions halt the drain without dropping the write', () => {
  // Each of these can resolve on its own — a re-login, the kill switch flipping
  // back, throttling easing off, or the upstream recovering. A financial write
  // queued against any of them must survive in the FIFO queue, never be deleted.
  for (const code of ['auth_required', 'writes_disabled', 'rate_limited', 'upstream_timeout', 'sheet_unavailable']) {
    assert.equal(decideDrain(code), 'halt', code);
  }
});

test('a permanent rejection is dropped rather than retried forever', () => {
  // Each of these is a request the gateway understood and refused for good.
  // Replaying it would fail identically and would block every write queued behind it.
  for (const code of [
    'validation_failed',
    'forbidden',
    'version_conflict',
    'not_found',
    'invalid_request',
    'unknown',
  ]) {
    assert.equal(decideDrain(code), 'dropped', code);
  }
});

test('an unknown code is dropped, never retried on a guess', () => {
  // A code this build has never seen must not be assumed transient.
  assert.equal(decideDrain('some_future_code'), 'dropped');
});

/** Stands in for `isFinanceApiError`, which needs the real error class. */
const isTyped = (code: string) => code.length > 0;

test('a typed error from the gateway is not treated as a connectivity failure', () => {
  assert.equal(isOfflineError({ code: 'version_conflict', message: 'stale' }, isTyped), false);
  assert.equal(isOfflineError({ code: 'forbidden', message: 'nope' }, isTyped), false);
});

test('a fetch-level failure is a connectivity failure', () => {
  // These are the messages React Native's fetch actually produces. "socket hang
  // up" is the one that is easy to miss and the one that happens most often.
  for (const message of ['Network request failed', 'request timeout', 'socket hang up', 'connect ECONNREFUSED', 'getaddrinfo ENOTFOUND', 'Aborted']) {
    assert.equal(isOfflineError(new TypeError(message), isTyped), true, message);
    assert.equal(isOfflineError(new Error(message), isTyped), true, message);
  }
});

test('a plain error that is not about the network is not a connectivity failure', () => {
  // Otherwise a bug in the client would be queued forever instead of surfacing.
  assert.equal(isOfflineError(new Error('cannot read property of undefined'), isTyped), false);
  assert.equal(isOfflineError(new Error('validation failed'), isTyped), false);
});

/* ─────────────── crash-after-commit end-to-end queue behavior ─────────────── */

type DrainRes = Awaited<ReturnType<typeof drainQueued>>;

const runDrain = async (
  send: (item: unknown) => Promise<unknown>,
  items: { id: number; action: string }[],
): Promise<{ res: DrainRes; removed: number[]; invalidated: string[] }> => {
  const removed: number[] = [];
  const invalidated: string[] = [];
  const res = await drainQueued(items as never, {
    send: (item) => send(item),
    decide: decideDrain,
    markAttempt: async () => undefined,
    markFailed: async () => undefined,
    remove: async (id) => { removed.push(id); },
    invalidate: async (action) => { invalidated.push(action); },
    isConnectivityFailure: () => false,
  });
  return { res, removed, invalidated };
};

test('crash-after-commit: a replayed write the server already applied drains as sent', async () => {
  // The gateway committed the write, the device died before recording the ack,
  // and the drain replays the SAME idempotency key. The server returns the cached
  // success without throwing, so the row is removed and counted as sent. No
  // second ledger row, and the queue never stalls.
  const { res, removed, invalidated } = await runDrain(async () => ({ ok: true, replayed: true }), [
    { id: 1, action: 'transactions:create' },
  ]);
  assert.equal(res.sent, 1);
  assert.equal(res.failed, 0);
  assert.equal(res.halted, false);
  assert.deepEqual(removed, [1]);
  assert.deepEqual(invalidated, ['transactions:create']);
});

test('a collision is surfaced and does not block later writes', async () => {
  const { res, removed } = await runDrain(async (item) => {
    if ((item as { id: number }).id === 1) throw new FinanceApiError('duplicate_request', 'collision');
    return { ok: true, replayed: false };
  }, [
    { id: 1, action: 'transactions:create' },
    { id: 2, action: 'debts:create' },
  ]);
  assert.equal(res.failed, 1);
  assert.equal(res.sent, 1, 'the FIFO queue continues past a permanent rejection');
  assert.equal(res.halted, false);
  assert.deepEqual(removed, [1, 2]);
});

test('writes disabled halts the drain and keeps every write queued', async () => {
  const { res, removed } = await runDrain(async () => {
    throw new FinanceApiError('writes_disabled', 'writes are off');
  }, [
    { id: 3, action: 'transactions:create' },
    { id: 4, action: 'debts:create' },
  ]);
  assert.equal(res.halted, true);
  assert.equal(res.sent, 0);
  assert.equal(removed.length, 0, 'a disabled write must not be dropped');
});
