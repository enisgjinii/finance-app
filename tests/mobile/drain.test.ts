import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decideDrain, isOfflineError } from '../../apps/mobile/src/sync/drain.ts';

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

test('a replay the server already has counts as sent, not as a failure', () => {
  // This is the crash-after-commit case: the gateway applied the write, the
  // device died before recording it, and the drain replays the same key.
  assert.equal(decideDrain('duplicate_request'), 'replayed');
});

test('losing connectivity halts the drain so later writes keep their order', () => {
  // Reordering matters: two writes to one record must not swap, or the second is
  // refused on a stale expectedSyncVersion.
  assert.equal(decideDrain('offline'), 'halt');
});

test('a permanent rejection is dropped rather than retried forever', () => {
  // Each of these is a request the gateway understood and refused. Replaying it
  // would fail identically and would block every write queued behind it.
  for (const code of [
    'validation_failed',
    'forbidden',
    'auth_required',
    'version_conflict',
    'writes_disabled',
    'not_found',
    'rate_limited',
    'upstream_timeout',
    'sheet_unavailable',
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
