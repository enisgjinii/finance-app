import test from 'node:test';
import assert from 'node:assert/strict';
import { handleGateway } from '../../api/_lib/handler.ts';
import { createMemoryCache } from '../../api/_lib/memory-cache.ts';
import { createSessionToken } from '../../api/_lib/session.ts';
import type { GatewayConfig } from '../../api/_lib/config.ts';
import type { GatewayRequest } from '../../api/_lib/types.ts';

const SECRET = 'test-secret';

/** Per-test caches keep upstream-call assertions deterministic. */
const noCache = { get: () => null, put: () => {} };

const baseConfig = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({
  appsScriptUrl: 'https://script.google.com/macros/s/TEST/exec',
  appsScriptToken: 'server-only-token',
  ownerEmail: 'owner@example.com',
  googleClientId: 'client-id.apps.googleusercontent.com',
  sessionSecret: SECRET,
  isProduction: false,
  allowDevBypass: false,
  ...over,
});

const req = (over: Partial<GatewayRequest> = {}): GatewayRequest => ({
  method: 'GET',
  path: '/api/finance/dashboard',
  query: {},
  headers: {},
  ...over,
});

const sessionCookieFor = (email = 'owner@example.com') => {
  const token = createSessionToken({ sub: '1', email, exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET);
  return { cookie: `finance_session=${token}` };
};

const stubUpstream = () => {
  const calls: string[] = [];
  const fetchImpl = (async (input: unknown) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ ok: true, action: 'getDashboard', data: { totalBalance: { EUR: 246920 } } }));
  }) as typeof fetch;
  return { calls, fetchImpl };
};

test('finance route without session → 401 auth_required', async () => {
  const response = await handleGateway(req(), { config: baseConfig() });
  assert.equal(response.status, 401);
  assert.equal((response.body as { error: { code: string } }).error.code, 'auth_required');
});

test('finance route with valid session → upstream passthrough, token server-side only', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const response = await handleGateway(req({ headers: sessionCookieFor() }), { config: baseConfig(), fetchAppsScript: fetchImpl, cache: noCache });
  assert.equal(response.status, 200);
  assert.deepEqual((response.body as { data: unknown }).data, { totalBalance: { EUR: 246920 } });
  assert.match(calls[0], /action=getDashboard/);
  assert.match(calls[0], /token=server-only-token/);
});

test('forged session cookie is rejected', async () => {
  const response = await handleGateway(req({ headers: { cookie: 'finance_session=abc.def' } }), { config: baseConfig() });
  assert.equal(response.status, 401);
});

test('every read segment maps to its Apps Script action', async () => {
  const map: Record<string, string> = {
    dashboard: 'getDashboard',
    transactions: 'getTransactions',
    accounts: 'getAccounts',
    pending: 'getPendingPayments',
    debts: 'getDebts',
    budget: 'getBudget',
    'car-goal': 'getCarGoal',
    analytics: 'getAnalyticsSummary',
  };
  for (const [segment, action] of Object.entries(map)) {
    const { calls, fetchImpl } = stubUpstream();
    const response = await handleGateway(
      req({ path: `/api/finance/${segment}`, headers: sessionCookieFor() }),
      { config: baseConfig(), fetchAppsScript: fetchImpl, cache: noCache },
    );
    assert.equal(response.status, 200, segment);
    assert.match(calls[0], new RegExp(`action=${action}`));
  }
});

test('unknown segment → 404', async () => {
  const response = await handleGateway(req({ path: '/api/finance/sse-logs', headers: sessionCookieFor() }), { config: baseConfig() });
  assert.equal(response.status, 404);
});

test('non-GET finance request → 405 writes_disabled (Phase A is read-only)', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { amount: 5 } }),
    { config: baseConfig() },
  );
  assert.equal(response.status, 405);
  assert.equal((response.body as { error: { code: string } }).error.code, 'writes_disabled');
});

test('client-supplied token/action params cannot override upstream credentials', async () => {
  const { calls, fetchImpl } = stubUpstream();
  await handleGateway(
    req({ headers: sessionCookieFor(), query: { action: 'evil', token: 'client-token' } }),
    { config: baseConfig(), fetchAppsScript: fetchImpl, cache: noCache },
  );
  assert.match(calls[0], /action=getDashboard/);
  assert.match(calls[0], /token=server-only-token/);
});

test('dev bypass only honored when flag set AND non-production', async () => {
  const { fetchImpl } = stubUpstream();
  const devBypass = await handleGateway(req(), { config: baseConfig({ sessionSecret: '', allowDevBypass: true }), fetchAppsScript: fetchImpl, cache: noCache });
  assert.equal(devBypass.status, 200);
  const prodAttempt = await handleGateway(req(), {
    config: baseConfig({ sessionSecret: '', allowDevBypass: false, isProduction: true }),
    fetchAppsScript: fetchImpl,
  });
  assert.equal(prodAttempt.status, 401);
});

test('GET /api/auth/session reports state', async () => {
  const anon = await handleGateway(req({ path: '/api/auth/session' }), { config: baseConfig() });
  assert.deepEqual(anon.body, { authenticated: false, authConfigured: true });
  const authed = await handleGateway(req({ path: '/api/auth/session', headers: sessionCookieFor() }), { config: baseConfig() });
  assert.equal((authed.body as { authenticated: boolean }).authenticated, true);
});

test('POST /api/auth/session verifies credential and sets httpOnly cookie', async () => {
  const response = await handleGateway(
    req({
      method: 'POST',
      path: '/api/auth/session',
      headers: { origin: 'http://localhost:5173', host: 'localhost:5173' },
      body: { credential: 'jwt' },
    }),
    {
      config: baseConfig(),
      verifyIdToken: (async () => ({ sub: '1', email: 'owner@example.com', aud: 'x', iss: 'x', exp: 0 })) as never,
    },
  );
  assert.equal(response.status, 200);
  assert.match(response.headers?.['set-cookie'] ?? '', /finance_session=/);
  assert.match(response.headers?.['set-cookie'] ?? '', /HttpOnly/);
});

test('POST /api/auth/session from a foreign origin → 403', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/auth/session', headers: { origin: 'https://evil.example', host: 'localhost:5173' }, body: { credential: 'jwt' } }),
    { config: baseConfig(), verifyIdToken: (async () => ({ sub: '1', email: 'owner@example.com', aud: 'x', iss: 'x', exp: 0 })) as never },
  );
  assert.equal(response.status, 403);
});

test('DELETE /api/auth/session clears the cookie', async () => {
  const response = await handleGateway(req({ method: 'DELETE', path: '/api/auth/session' }), { config: baseConfig() });
  assert.match(response.headers?.['set-cookie'] ?? '', /Max-Age=0/);
});

test('unconfigured auth fails closed with 503', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/auth/session', body: { credential: 'jwt' }, headers: { origin: 'http://h', host: 'h' } }),
    { config: baseConfig({ googleClientId: '', sessionSecret: '', ownerEmail: '' }) },
  );
  assert.equal(response.status, 503);
});

/* ─────────── gateway response cache (fresh / stale / dedup / auth-before-cache) ─────────── */

test('cached responses do not hit the upstream twice', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const cache = createMemoryCache();
  const deps = { config: baseConfig(), fetchAppsScript: fetchImpl, cache };
  await handleGateway(req({ headers: sessionCookieFor() }), deps);
  await handleGateway(req({ headers: sessionCookieFor() }), deps);
  assert.equal(calls.length, 1);
});

test('upstream failure falls back to stale data (200 + x-finance-stale)', async () => {
  const cache = createMemoryCache();
  const ok = stubUpstream();
  await handleGateway(req({ headers: sessionCookieFor() }), { config: baseConfig(), fetchAppsScript: ok.fetchImpl, cache });
  const failing = (async () => {
    throw new Error('upstream down');
  }) as unknown as typeof fetch;
  // Simulate the fresh tier expiring while the stale tier is still alive.
  const expiredFresh = { get: (k: string) => (k.startsWith('fresh:') ? null : cache.get(k)), put: (k: string, v: string, t: number) => cache.put(k, v, t) };
  const response = await handleGateway(req({ headers: sessionCookieFor() }), { config: baseConfig(), fetchAppsScript: failing, cache: expiredFresh });
  assert.equal(response.status, 200);
  assert.equal(response.headers?.['x-finance-stale'], '1');
  assert.deepEqual((response.body as { data: unknown }).data, { totalBalance: { EUR: 246920 } });
});

test('concurrent identical reads coalesce into one upstream call', async () => {
  let resolveCall: ((value: Response) => void) | undefined;
  let hits = 0;
  const fetchImpl = (() => {
    hits += 1;
    return new Promise<Response>((resolve) => {
      resolveCall = resolve;
    });
  }) as unknown as typeof fetch;
  const cache = createMemoryCache();
  const deps = { config: baseConfig(), fetchAppsScript: fetchImpl, cache };
  const first = handleGateway(req({ headers: sessionCookieFor() }), deps);
  const second = handleGateway(req({ headers: sessionCookieFor() }), deps);
  resolveCall?.(new Response(JSON.stringify({ ok: true, data: { hello: 1 } })));
  const [a, b] = await Promise.all([first, second]);
  assert.equal(hits, 1);
  assert.equal(a.status, 200);
  assert.equal((b.body as { data: { hello: number } }).data.hello, 1);
});

test('unauthenticated requests can never read the cache', async () => {
  const cache = createMemoryCache();
  const { fetchImpl } = stubUpstream();
  await handleGateway(req({ headers: sessionCookieFor() }), { config: baseConfig(), fetchAppsScript: fetchImpl, cache });
  const anonymous = await handleGateway(req(), { config: baseConfig(), fetchAppsScript: fetchImpl, cache });
  assert.equal(anonymous.status, 401);
});
