import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRateLimiter } from '../../api/_lib/rate-limit.ts';

/**
 * The limiter protects the Apps Script quota, but it also runs on a long-lived
 * process (the MCP HTTP server). An unbounded key space is a memory leak an
 * unauthenticated caller can trigger, so the cap has to be a real bound.
 */
test('a per-identity bucket is enforced and then released', () => {
  const limiter = createRateLimiter();
  const now = 1_000_000;
  for (let i = 0; i < 3; i += 1) assert.equal(limiter.check('owner', now, 3, 60_000).allowed, true);
  assert.equal(limiter.check('owner', now, 3, 60_000).allowed, false);
  // The window rolls over rather than locking the identity out permanently.
  assert.equal(limiter.check('owner', now + 60_001, 3, 60_000).allowed, true);
});

test('identities are limited independently', () => {
  const limiter = createRateLimiter();
  const now = 1_000_000;
  for (let i = 0; i < 2; i += 1) limiter.check('a', now, 2, 60_000);
  assert.equal(limiter.check('a', now, 2, 60_000).allowed, false);
  assert.equal(limiter.check('b', now, 2, 60_000).allowed, true);
});

test('a blocked caller is told how long to wait', () => {
  const limiter = createRateLimiter();
  const now = 1_000_000;
  limiter.check('owner', now, 1, 60_000);
  const blocked = limiter.check('owner', now + 5_000, 1, 60_000);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.retryAfterSeconds, 55);
});

test('the bucket map stays bounded no matter how many keys arrive', () => {
  // An unauthenticated caller controls the key (their IP), so the limiter must
  // cap its own memory rather than trusting the caller to be well behaved.
  const limiter = createRateLimiter(100);
  const now = 1_000_000;
  for (let i = 0; i < 10_000; i += 1) limiter.check(`ip-${i}`, now, 120, 60_000);
  assert.ok(limiter.size() <= 100, `expected at most 100 buckets, found ${limiter.size()}`);
});

test('expired buckets are reclaimed', () => {
  const limiter = createRateLimiter(50);
  const now = 1_000_000;
  for (let i = 0; i < 40; i += 1) limiter.check(`ip-${i}`, now, 120, 60_000);
  assert.equal(limiter.size(), 40);
  // Well past every window: everything is reclaimable.
  for (let i = 40; i < 60; i += 1) limiter.check(`late-${i}`, now + 120_000, 120, 60_000);
  assert.ok(limiter.size() <= 50, `expected the expired buckets to be reclaimed, found ${limiter.size()}`);
});

test('reset clears everything, as the shared limiter needs between tests', () => {
  const limiter = createRateLimiter();
  limiter.check('a', 1_000_000, 1, 60_000);
  assert.equal(limiter.size(), 1);
  limiter.reset();
  assert.equal(limiter.size(), 0);
});
