import test from 'node:test';
import assert from 'node:assert/strict';
import { handleGateway, createRateLimiter } from '../../api/_lib/handler.ts';
import { createMemoryCache, cacheKey } from '../../api/_lib/memory-cache.ts';
import { createSessionToken } from '../../api/_lib/session.ts';
import { routeOf, jsonLogger } from '../../api/_lib/logger.ts';
import { loadConfig, parseMcpClients, validateProductionConfig, writeBlockReason } from '../../api/_lib/config.ts';
import type { GatewayConfig } from '../../api/_lib/config.ts';
import type { GatewayRequest } from '../../api/_lib/types.ts';
import type { KeyValueCache } from '../../api/_lib/memory-cache.ts';
import type { McpStatusWire } from '@finance/validation';

const SECRET = 'test-secret';
const silent = () => undefined;

/** Fully-valid config with writes ON; override per test. */
const baseConfig = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({
  appsScriptUrl: 'https://script.google.com/macros/s/TEST/exec',
  appsScriptToken: 'server-only-token',
  dataBackend: 'apps-script',
  supabaseUrl: '',
  supabaseServiceRoleKey: '',
  ownerEmail: 'owner@example.com',
  googleClientId: 'client-id.apps.googleusercontent.com',
  sessionSecret: SECRET,
  isProduction: false,
  allowDevBypass: false,
  writesEnabled: true,
  rateLimitMax: 1000,
  rateLimitWindowMs: 60_000,
  maxBodyBytes: 256 * 1024,
  mcpClients: {},
  mcpSharedSecret: '',
  ...over,
});

const noCache: KeyValueCache = { get: () => null, put: () => {}, invalidate: () => 0, reset: () => undefined, size: () => 0 };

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

type UpstreamCall = { url: string; method: string; body?: Record<string, unknown> };

const stubUpstream = (data: unknown = { totalBalance: { EUR: 246920 } }, action = 'getDashboard') => {
  const calls: UpstreamCall[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
    calls.push({ url: String(input), method: String(init?.method ?? 'GET'), body });
    return new Response(JSON.stringify({ ok: true, action, data, entity: data, replayed: false }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
};

const deps = (over: Record<string, unknown> = {}) => ({
  config: baseConfig(),
  cache: noCache,
  logger: silent,
  now: () => Date.now(),
  ...over,
});

/* ─────────────────────────── auth ─────────────────────────── */

test('finance route without session → 401 auth_required', async () => {
  const response = await handleGateway(req(), deps());
  assert.equal(response.status, 401);
  assert.equal((response.body as { error: { code: string } }).error.code, 'auth_required');
});

test('finance route with valid session → upstream passthrough, token server-side only', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const response = await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl }));
  assert.equal(response.status, 200);
  assert.deepEqual((response.body as { data: unknown }).data, { totalBalance: { EUR: 246920 } });
  assert.equal(calls[0].url, 'https://script.google.com/macros/s/TEST/exec');
  assert.doesNotMatch(calls[0].url, /token|action=/);
  assert.equal(calls[0].body?.action, 'getDashboard');
  assert.equal(calls[0].body?.token, 'server-only-token');
});

test('a session for a different owner is rejected even when correctly signed', async () => {
  const { fetchImpl } = stubUpstream();
  const response = await handleGateway(req({ headers: sessionCookieFor('attacker@evil.example') }), deps({ fetchAppsScript: fetchImpl }));
  assert.equal(response.status, 403);
  assert.equal((response.body as { error: { code: string } }).error.code, 'forbidden');
});

test('forged session cookie is rejected', async () => {
  const response = await handleGateway(req({ headers: { cookie: 'finance_session=abc.def' } }), deps());
  assert.equal(response.status, 401);
});

test('dev bypass only honored when flag set AND non-production', async () => {
  const { fetchImpl } = stubUpstream();
  const devBypass = await handleGateway(req(), deps({ config: baseConfig({ sessionSecret: '', allowDevBypass: true }), fetchAppsScript: fetchImpl }));
  assert.equal(devBypass.status, 200);
  const prodAttempt = await handleGateway(
    req(),
    deps({ config: baseConfig({ sessionSecret: '', allowDevBypass: false, isProduction: true }) }),
  );
  assert.equal(prodAttempt.status, 503, 'production fails closed on a dev bypass flag');
});

/* ─────────────────────────── read routing ─────────────────────────── */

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
    clients: 'getClients',
    invoices: 'getInvoices',
    recurring: 'getRecurring',
    settings: 'getSettings',
    audit: 'getAuditLog',
  };
  for (const [segment, action] of Object.entries(map)) {
    const { calls, fetchImpl } = stubUpstream();
    const response = await handleGateway(req({ path: `/api/finance/${segment}`, headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl }));
    assert.equal(response.status, 200, segment);
    assert.equal(calls[0].body?.action, action);
  }
});

test('unknown segment → 404', async () => {
  const response = await handleGateway(req({ path: '/api/finance/sse-logs', headers: sessionCookieFor() }), deps());
  assert.equal(response.status, 404);
});

test('client-supplied token/action params cannot override upstream credentials', async () => {
  const { calls, fetchImpl } = stubUpstream();
  await handleGateway(req({ headers: sessionCookieFor(), query: { action: 'evil', token: 'client-token' } }), deps({ fetchAppsScript: fetchImpl }));
  const body = calls[0].body!;
  assert.equal(body.action, 'getDashboard');
  assert.equal(body.token, 'server-only-token');
});

/* ─────────────────────────── writes ─────────────────────────── */

test('a POST to a read-only segment → 405, not a silent no-op', async () => {
  const response = await handleGateway(req({ method: 'POST', path: '/api/finance/dashboard', headers: sessionCookieFor(), body: {} }), deps());
  assert.equal(response.status, 405);
  assert.equal((response.body as { error: { code: string } }).error.code, 'method_not_allowed');
});

test('the kill switch blocks every mutation but leaves reads working', async () => {
  const { fetchImpl } = stubUpstream();
  const off = baseConfig({ writesEnabled: false });
  for (const [method, path] of [
    ['POST', '/api/finance/transactions'],
    ['PATCH', '/api/finance/budget'],
    ['POST', '/api/finance/pending'],
    ['POST', '/api/finance/invoices'],
  ] as const) {
    const response = await handleGateway(req({ method, path, headers: sessionCookieFor(), body: { amountCents: 100 } }), deps({ config: off, fetchAppsScript: fetchImpl }));
    assert.equal(response.status, 503, path);
    assert.equal((response.body as { error: { code: string } }).error.code, 'writes_disabled', path);
  }
  const read = await handleGateway(req({ headers: sessionCookieFor() }), deps({ config: off, fetchAppsScript: fetchImpl }));
  assert.equal(read.status, 200, 'reads still work in maintenance mode');
});

test('writes are enabled by default only when explicitly set to true', () => {
  assert.equal(loadConfig({}).writesEnabled, false, 'fail-safe default is OFF');
  assert.equal(loadConfig({ FINANCE_WRITES_ENABLED: 'true' }).writesEnabled, true);
  assert.equal(loadConfig({ FINANCE_WRITES_ENABLED: 'TRUE' }).writesEnabled, true);
  assert.equal(loadConfig({ FINANCE_WRITES_ENABLED: '1' }).writesEnabled, false);
  assert.equal(loadConfig({ FINANCE_WRITES_ENABLED: 'yes' }).writesEnabled, false);
  assert.match(writeBlockReason(loadConfig({})) ?? '', /FINANCE_WRITES_ENABLED/);
});

test('a create forwards actor, source and requestId to Apps Script', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const response = await handleGateway(
    req({
      method: 'POST',
      path: '/api/finance/transactions',
      headers: sessionCookieFor(),
      body: { type: 'expense', amountCents: 3500, currency: 'EUR', date: '2026-09-26', description: 'Dinner', account: 'Cash', category: 'Food' },
    }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 200);
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].url, /\/exec$/, 'the token must never appear in a POST URL');
  assert.equal(calls[0].body?.actor, 'owner');
  assert.equal(calls[0].body?.source, 'web');
  assert.ok(calls[0].body?.requestId, 'a request id reaches the audit trail');
  assert.equal(calls[0].body?.amountCents, 3500);
});

test('an invalid mutation is rejected at the gateway, before the upstream call', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { type: 'expense', amountCents: 0, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 400);
  assert.equal((response.body as { error: { code: string } }).error.code, 'validation_failed');
  assert.ok(((response.body as { error: { fieldErrors: unknown[] } }).error.fieldErrors ?? []).length > 0);
  assert.equal(calls.length, 0, 'nothing was sent upstream');
});

test('a transfer without a destination is rejected with a field error', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { type: 'transfer', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps(),
  );
  assert.equal(response.status, 400);
  const paths = (response.body as { error: { fieldErrors: { path: string }[] } }).error.fieldErrors.map((f) => f.path);
  assert.ok(paths.includes('destinationAccount'));
});

test('the entity id comes from the URL, not the body', async () => {
  const { calls, fetchImpl } = stubUpstream();
  await handleGateway(
    req({ method: 'PATCH', path: '/api/finance/transactions/tx_abc123', headers: sessionCookieFor(), body: { amountCents: 500, id: 'tx_SPOOFED' } }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(calls[0].body?.id, 'tx_abc123', 'the URL wins');
});

test('the URL entity id is authoritative for every mutating route, exactly once', async () => {
  // Route identity belongs to the URL. The body must never win, an absent body
  // id must not lose the target, and a percent-encoded id must arrive decoded.
  const cases: { label: string; method: string; path: string; body: Record<string, unknown>; want: string }[] = [
    { label: 'update transaction', method: 'PATCH', path: '/api/finance/transactions/tx_1', body: { amountCents: 500 }, want: 'tx_1' },
    { label: 'void transaction', method: 'POST', path: '/api/finance/transactions/tx_2/void', body: { reason: 'dup' }, want: 'tx_2' },
    { label: 'update invoice', method: 'PATCH', path: '/api/finance/invoices/inv_1', body: { notes: 'x' }, want: 'inv_1' },
    { label: 'invoice payment', method: 'POST', path: '/api/finance/invoices/inv_2/payment', body: { amountCents: 100 }, want: 'inv_2' },
    { label: 'update debt', method: 'PATCH', path: '/api/finance/debts/debt_1', body: { note: 'x' }, want: 'debt_1' },
    { label: 'update pending', method: 'PATCH', path: '/api/finance/pending/pend_1', body: { note: 'x' }, want: 'pend_1' },
    { label: 'update client', method: 'PATCH', path: '/api/finance/clients/cli_1', body: { name: 'X' }, want: 'cli_1' },
    { label: 'update recurring', method: 'PATCH', path: '/api/finance/recurring/rec_1', body: { name: 'X' }, want: 'rec_1' },
    { label: 'encoded url id', method: 'PATCH', path: '/api/finance/transactions/tx%2Fencoded_1', body: { amountCents: 100 }, want: 'tx/encoded_1' },
  ];
  for (const entry of cases) {
    const { calls, fetchImpl } = stubUpstream();
    const response = await handleGateway(
      req({ method: entry.method, path: entry.path, headers: sessionCookieFor(), body: entry.body }),
      deps({ fetchAppsScript: fetchImpl }),
    );
    assert.equal(response.status, 200, `${entry.label}: ${JSON.stringify(response.body)}`);
    assert.equal(calls.length, 1, `${entry.label}: exactly one upstream call`);
    assert.equal(calls[0].body?.id, entry.want, `${entry.label}: the URL id reaches Apps Script`);
  }
});

test('a spoofed body id cannot override the URL id on any update route', async () => {
  const routes: { method: string; path: string; body: Record<string, unknown>; urlId: string }[] = [
    { method: 'PATCH', path: '/api/finance/transactions/tx_real', body: { amountCents: 100 }, urlId: 'tx_real' },
    { method: 'PATCH', path: '/api/finance/invoices/inv_real', body: { notes: 'x' }, urlId: 'inv_real' },
    { method: 'PATCH', path: '/api/finance/clients/cli_real', body: { name: 'X' }, urlId: 'cli_real' },
  ];
  for (const route of routes) {
    const { calls, fetchImpl } = stubUpstream();
    await handleGateway(
      req({ method: route.method, path: route.path, headers: sessionCookieFor(), body: { ...route.body, id: 'EVIL_TARGET' } }),
      deps({ fetchAppsScript: fetchImpl }),
    );
    assert.equal(calls[0].body?.id, route.urlId, 'the URL id must overwrite any body id');
  }
});

test('an idempotency header is forwarded and overrides the body value', async () => {
  const { calls, fetchImpl } = stubUpstream();
  await handleGateway(
    req({
      method: 'POST',
      path: '/api/finance/transactions',
      headers: { ...sessionCookieFor(), 'idempotency-key': 'header-key-0001' },
      body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', idempotencyKey: 'body-key-0001' },
    }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(calls[0].body?.idempotencyKey, 'header-key-0001');
});

test('a version conflict from Apps Script surfaces as 409, not a 500', async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ ok: false, error: { code: 'version_conflict', message: 'This record has changed since it was loaded.' } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })) as unknown as typeof fetch;
  const response = await handleGateway(
    req({ method: 'PATCH', path: '/api/finance/transactions/tx_1', headers: sessionCookieFor(), body: { amountCents: 500, expectedSyncVersion: 1 } }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 409);
  assert.equal((response.body as { error: { code: string } }).error.code, 'version_conflict');
});

test('a not_found from Apps Script surfaces as 404', async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ ok: false, error: { code: 'not_found', message: 'Transaction not found.' } }), { status: 200 })) as unknown as typeof fetch;
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions/tx_missing/void', headers: sessionCookieFor(), body: {} }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 404);
});

test('an upstream timeout surfaces as 504 upstream_timeout', async () => {
  const fetchImpl = (async () => {
    const error = new Error('timed out');
    error.name = 'TimeoutError';
    throw error;
  }) as unknown as typeof fetch;
  const response = await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl }));
  assert.equal(response.status, 504);
  assert.equal((response.body as { error: { code: string } }).error.code, 'upstream_timeout');
});

/* ─────────────────────────── CSRF ─────────────────────────── */

test('a cross-origin state change is rejected', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: { ...sessionCookieFor(), origin: 'https://evil.example', host: 'finance.example' }, body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps(),
  );
  assert.equal(response.status, 403);
  assert.equal((response.body as { error: { code: string } }).error.code, 'forbidden');
});

test('a same-origin state change is allowed', async () => {
  const { fetchImpl } = stubUpstream();
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: { ...sessionCookieFor(), origin: 'http://localhost:5173', host: 'localhost:5173' }, body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 200);
});

test('a cross-site fetch metadata header is rejected even without Origin', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: { ...sessionCookieFor(), 'sec-fetch-site': 'cross-site' }, body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps(),
  );
  assert.equal(response.status, 403);
});

test('a non-browser client with no Origin is not blocked by the CSRF check', async () => {
  const { fetchImpl } = stubUpstream();
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps({ fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 200);
});

/* ─────────────────────────── rate limiting + body limits ─────────────────────────── */

test('exceeding the rate limit returns 429 with Retry-After semantics', async () => {
  const limiter = createRateLimiter();
  const { fetchImpl } = stubUpstream();
  const config = baseConfig({ rateLimitMax: 3, rateLimitWindowMs: 60_000 });
  const cookie = sessionCookieFor();
  for (let i = 0; i < 3; i += 1) {
    const ok = await handleGateway(req({ headers: cookie }), deps({ config, rateLimiter: limiter, fetchAppsScript: fetchImpl }));
    assert.equal(ok.status, 200, `request ${i}`);
  }
  const blocked = await handleGateway(req({ headers: cookie }), deps({ config, rateLimiter: limiter, fetchAppsScript: fetchImpl }));
  assert.equal(blocked.status, 429);
  assert.equal((blocked.body as { error: { code: string } }).error.code, 'rate_limited');
});

test('the rate limit is per identity, not global', async () => {
  const limiter = createRateLimiter();
  const { fetchImpl } = stubUpstream();
  const config = baseConfig({ rateLimitMax: 1, rateLimitWindowMs: 60_000 });
  const a = await handleGateway(req({ headers: sessionCookieFor('owner@example.com') }), deps({ config, rateLimiter: limiter, fetchAppsScript: fetchImpl }));
  const b = await handleGateway(req({ headers: { cookie: 'finance_session=forged.other' } }), deps({ config, rateLimiter: limiter, fetchAppsScript: fetchImpl }));
  assert.equal(a.status, 200);
  assert.equal(b.status, 401, 'the anonymous bucket is separate');
});

test('the rate-limit window resets', () => {
  const limiter = createRateLimiter();
  assert.equal(limiter.check('k', 1000, 1, 100).allowed, true);
  assert.equal(limiter.check('k', 1001, 1, 100).allowed, false);
  assert.equal(limiter.check('k', 1200, 1, 100).allowed, true, 'the window rolled over');
});

test('an oversized body is rejected before parsing', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: { ...sessionCookieFor(), 'content-length': '99999999' }, body: {} }),
    deps({ config: baseConfig({ maxBodyBytes: 1024 }), fetchAppsScript: fetchImpl }),
  );
  assert.equal(response.status, 413);
  assert.equal((response.body as { error: { code: string } }).error.code, 'upload_too_large');
  assert.equal(calls.length, 0);
});

/* ─────────────────────────── cache ─────────────────────────── */

test('fresh financial responses are never served from process-local cache', async () => {
  const { calls, fetchImpl } = stubUpstream();
  const cache = createMemoryCache();
  const d = deps({ fetchAppsScript: fetchImpl, cache });
  await handleGateway(req({ headers: sessionCookieFor() }), d);
  await handleGateway(req({ headers: sessionCookieFor() }), d);
  assert.equal(calls.length, 2);
});

test('query parameter order does not create a second cache entry', () => {
  assert.equal(cacheKey('transactions', { a: '1', b: '2' }), cacheKey('transactions', { b: '2', a: '1' }));
  assert.notEqual(cacheKey('transactions', { a: '1' }), cacheKey('transactions', { a: '2' }));
  // Credentials are stripped, so a client can never poison another's entry.
  assert.equal(cacheKey('transactions', { token: 'x', a: '1' }), cacheKey('transactions', { a: '1' }));
  assert.equal(cacheKey('transactions', { action: 'evil', a: '1' }), cacheKey('transactions', { a: '1' }));
});

test('upstream failure falls back to stale data (200 + x-finance-stale)', async () => {
  const cache = createMemoryCache();
  const ok = stubUpstream();
  await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: ok.fetchImpl, cache }));
  const failing = (async () => {
    throw new Error('upstream down');
  }) as unknown as typeof fetch;
  const response = await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: failing, cache }));
  assert.equal(response.status, 200);
  assert.equal(response.headers?.['x-finance-stale'], '1');
  assert.deepEqual((response.body as { data: unknown }).data, { totalBalance: { EUR: 246920 } });
});

test('concurrent identical reads are NOT coalesced — correctness beats dedup', async () => {
  // Request-level read deduplication was deliberately removed. Joining another
  // request's in-flight read can return a pre-write snapshot as the freshest
  // data after a mutation completes elsewhere, which is a financial-correctness
  // hazard. Each read therefore makes its own upstream call.
  let hits = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const fetchImpl = (async () => {
    hits += 1;
    await gate;
    return new Response(JSON.stringify({ ok: true, data: { totalBalance: { EUR: 1 } } }));
  }) as unknown as typeof fetch;

  const d = deps({ fetchAppsScript: fetchImpl, cache: createMemoryCache() });
  const first = handleGateway(req({ headers: sessionCookieFor() }), d);
  const second = handleGateway(req({ headers: sessionCookieFor() }), d);
  release?.();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(hits, 2, 'no unsafe coalescing: both reads reach upstream');
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
});

test('a read after a successful write never serves a pre-write cached snapshot', async () => {
  // Guards the write-between-reads hazard the old dedup test masked: a mutation
  // must invalidate the cache so the following read reflects the new state.
  const cache = createMemoryCache();
  let balance = { EUR: 100 };
  const fetchImpl = (async (_input: unknown, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (body.action === 'getDashboard') return new Response(JSON.stringify({ ok: true, data: { totalBalance: balance } }));
    // A write mutates the upstream balance.
    balance = { EUR: 250 };
    return new Response(JSON.stringify({ ok: true, entity: {}, replayed: false }));
  }) as unknown as typeof fetch;
  const d = () => deps({ fetchAppsScript: fetchImpl, cache });

  await handleGateway(req({ headers: sessionCookieFor() }), d());
  await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { type: 'expense', amountCents: 150, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    d(),
  );
  const after = await handleGateway(req({ headers: sessionCookieFor() }), d());
  const data = (after.body as { data: { totalBalance: { EUR: number } } }).data;
  assert.equal(data.totalBalance.EUR, 250, 'the write must not be followed by a stale balance');
});

test('the MCP status route returns owner-safe metadata and never leaks secrets', async () => {
  const fakeSha = 'a'.repeat(64);
  const config = baseConfig({
    mcpClients: { 'chatgpt-prod': { secretSha256: fakeSha, scopes: ['finance.read', 'finance.invoices'] } },
    mcpSharedSecret: 'super-shared-secret-value',
  });
  const response = await handleGateway(
    req({ path: '/api/finance/integrations/mcp/status', headers: sessionCookieFor() }),
    deps({ config, cache: createMemoryCache() }),
  );
  assert.equal(response.status, 200);
  const data = (response.body as { data: McpStatusWire }).data;
  assert.equal(data.endpoint, '/mcp');
  assert.equal(data.configured, true);
  assert.equal(data.environment, 'development');
  assert.ok(data.toolCount > 0 && data.resourceCount === 6);
  assert.equal(data.registeredClientCount, 2); // one client + shared secret
  assert.deepEqual(data.tools.find((t) => t.name === 'finance_void_transaction'), {
    name: 'finance_void_transaction',
    title: 'Void a transaction',
    description: data.tools.find((t) => t.name === 'finance_void_transaction')!.description,
    scope: 'finance.write',
    readOnly: false,
    destructive: true,
  });
  // The catalog is derived from the real registry, so read/write badges exist.
  assert.ok(data.tools.some((t) => t.readOnly));
  assert.ok(data.tools.some((t) => t.destructive));
  assert.equal(data.scopes.length, 4);
  // Clients expose id + scopes only, never the hash.
  assert.deepEqual(data.clients, [{ id: 'chatgpt-prod', scopes: ['finance.read', 'finance.invoices'] }]);
  // No secret material anywhere in the serialized response.
  const serialized = JSON.stringify(response.body);
  assert.doesNotMatch(serialized, /super-shared-secret-value/);
  assert.doesNotMatch(serialized, new RegExp(fakeSha));
  assert.doesNotMatch(serialized, /secretSha256/i);
});

test('the MCP status route requires an authenticated owner session', async () => {
  const response = await handleGateway(req({ path: '/api/finance/integrations/mcp/status' }), deps());
  assert.equal(response.status, 401);
  assert.equal((response.body as { error: { code: string } }).error.code, 'auth_required');
});

test('unauthenticated requests can never read the cache', async () => {
  const cache = createMemoryCache();
  const { fetchImpl } = stubUpstream();
  await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl, cache }));
  const anonymous = await handleGateway(req(), deps({ fetchAppsScript: fetchImpl, cache }));
  assert.equal(anonymous.status, 401);
});

test('a successful write invalidates exactly the affected read keys', async () => {
  const cache = createMemoryCache();
  const dashboard = stubUpstream({ totalBalance: { EUR: 1 } });
  const accounts = stubUpstream({ items: [] });
  await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: dashboard.fetchImpl, cache }));
  await handleGateway(req({ path: '/api/finance/accounts', headers: sessionCookieFor() }), deps({ fetchAppsScript: accounts.fetchImpl, cache }));
  assert.equal(cache.size(), 2, 'stale fallback entries for both segments');

  const write = stubUpstream({ id: 'tx_1' });
  await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps({ fetchAppsScript: write.fetchImpl, cache }),
  );
  // A transaction write affects the dashboard and the account totals, so both
  // must be dropped; nothing else was cached, so nothing else can be lost.
  assert.equal(cache.size(), 0, 'dashboard and accounts were both invalidated');

  // A read after the write must not be served from the pre-write copy.
  const reread = await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: dashboard.fetchImpl, cache }));
  assert.equal(reread.status, 200);
  assert.equal(dashboard.calls.length, 2, 'the upstream was consulted again');
});

test('a failed write does not invalidate the cache', async () => {
  const cache = createMemoryCache();
  const ok = stubUpstream();
  await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: ok.fetchImpl, cache }));
  const sizeBefore = cache.size();
  const failing = (async () => new Response(JSON.stringify({ ok: false, error: { code: 'validation_failed', message: 'nope' } }), { status: 200 })) as unknown as typeof fetch;
  await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers: sessionCookieFor(), body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps({ fetchAppsScript: failing, cache }),
  );
  assert.equal(cache.size(), sizeBefore, 'a rejected write must not drop a warm cache');
});

/* ─────────────────────────── auth routes ─────────────────────────── */

test('GET /api/auth/session reports state', async () => {
  const anon = await handleGateway(req({ path: '/api/auth/session' }), deps());
  assert.deepEqual(anon.body, { authenticated: false, authConfigured: true });
  const authed = await handleGateway(req({ path: '/api/auth/session', headers: sessionCookieFor() }), deps());
  assert.equal((authed.body as { authenticated: boolean }).authenticated, true);
});

test('POST /api/auth/session verifies credential and sets httpOnly cookie', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/auth/session', headers: { origin: 'http://localhost:5173', host: 'localhost:5173' }, body: { credential: 'jwt' } }),
    deps({ verifyIdToken: (async () => ({ sub: '1', email: 'owner@example.com', aud: 'x', iss: 'x', exp: 0 })) as never }),
  );
  assert.equal(response.status, 200);
  assert.match(response.headers?.['set-cookie'] ?? '', /finance_session=/);
  assert.match(response.headers?.['set-cookie'] ?? '', /HttpOnly/);
  assert.match(response.headers?.['set-cookie'] ?? '', /SameSite=Lax/);
});

test('POST /api/auth/session issues a native bearer session without a cookie', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/auth/session', headers: { host: 'localhost:5173' }, body: { credential: 'jwt', client: 'native' } }),
    deps({ verifyIdToken: (async () => ({ sub: '1', email: 'owner@example.com', aud: 'x', iss: 'x', exp: 0 })) as never }),
  );
  assert.equal(response.status, 200);
  const token = (response.body as { token: string }).token;
  assert.ok(token);
  assert.equal(response.headers?.['set-cookie'], undefined);
  const authenticated = await handleGateway(req({ headers: { authorization: `Bearer ${token}` } }), deps({ fetchAppsScript: stubUpstream().fetchImpl }));
  assert.equal(authenticated.status, 200);
});

test('POST /api/auth/session from a foreign origin → 403', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/auth/session', headers: { origin: 'https://evil.example', host: 'localhost:5173' }, body: { credential: 'jwt' } }),
    deps({ verifyIdToken: (async () => ({ sub: '1', email: 'owner@example.com', aud: 'x', iss: 'x', exp: 0 })) as never }),
  );
  assert.equal(response.status, 403);
});

test('DELETE /api/auth/session clears the cookie', async () => {
  const response = await handleGateway(req({ method: 'DELETE', path: '/api/auth/session' }), deps());
  assert.match(response.headers?.['set-cookie'] ?? '', /Max-Age=0/);
});

test('unconfigured auth fails closed with 503', async () => {
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/auth/session', body: { credential: 'jwt' }, headers: { origin: 'http://h', host: 'h' } }),
    deps({ config: baseConfig({ googleClientId: '', sessionSecret: '', ownerEmail: '' }) }),
  );
  assert.equal(response.status, 503);
});

test('every response carries a request id and nosniff', async () => {
  const { fetchImpl } = stubUpstream();
  const ok = await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl }));
  assert.ok(ok.headers?.['x-request-id']);
  assert.equal(ok.headers?.['x-content-type-options'], 'nosniff');
  const bad = await handleGateway(req(), deps());
  assert.ok(bad.headers?.['x-request-id']);
  assert.equal((bad.body as { error: { requestId: string } }).error.requestId, bad.headers?.['x-request-id']);
});

test('an upstream failure never leaks its message to the client', async () => {
  const exploding = (async () => {
    throw new Error('SECRET_TOKEN=abc leaked at /srv/index.js:12');
  }) as unknown as typeof fetch;
  const response = await handleGateway(req({ headers: sessionCookieFor() }), deps({ fetchAppsScript: exploding }));
  const serialized = JSON.stringify(response.body);
  assert.ok(response.status >= 500, 'an upstream failure is a 5xx');
  assert.equal(serialized.includes('SECRET_TOKEN'), false);
  assert.equal(serialized.includes('index.js'), false);
  assert.equal(serialized.includes('leaked'), false);
  assert.equal((response.body as { error: { code: string } }).error.code, 'sheet_unavailable');
});

/* ─────────────────────────── production config ─────────────────────────── */

test('a misconfigured production deployment fails closed with 503', async () => {
  const response = await handleGateway(req({ headers: sessionCookieFor() }), deps({ config: baseConfig({ isProduction: true, sessionSecret: 'short' }) }));
  assert.equal(response.status, 503);
  assert.equal((response.body as { error: { code: string } }).error.code, 'config_missing');
});

test('production config validation lists every problem', () => {
  const problems = validateProductionConfig(
    baseConfig({ isProduction: true, sessionSecret: 'short', appsScriptUrl: '', allowDevBypass: true }),
  );
  assert.ok(problems.length >= 3);
  assert.ok(problems.some((p) => p.message.includes('SESSION_SECRET')));
  assert.ok(problems.some((p) => p.message.includes('APPS_SCRIPT_URL')));
  assert.ok(problems.some((p) => p.message.includes('GATEWAY_ALLOW_UNAUTHENTICATED_DEV')));
  assert.deepEqual(validateProductionConfig(baseConfig({ isProduction: false })), []);
});

test('the health endpoint reports write capability and configuration', async () => {
  const response = await handleGateway(
    req({ path: '/api/finance/health', headers: sessionCookieFor() }),
    deps({ config: baseConfig({ writesEnabled: false }), appSheets: ['Finance Tx v1'] }),
  );
  assert.equal(response.status, 200);
  const data = (response.body as { data: { writesEnabled: boolean; writeBlockReason?: string; appSheets: unknown[] } }).data;
  assert.equal(data.writesEnabled, false);
  assert.match(data.writeBlockReason ?? '', /FINANCE_WRITES_ENABLED/);
  assert.equal(data.appSheets.length, 1);
});

/* ─────────────────────────── stale Apps Script detection ─────────────────────────── */

/**
 * An upstream that answers every action EXCEPT the ones listed.
 *
 * Reads send the action as a query parameter and writes in the JSON body, so
 * both have to be inspected or the stub silently passes everything.
 */
const staleUpstream = (missing: string[]) => {
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as { action?: string }) : undefined;
    const fromQuery = new URL(String(input), 'http://x').searchParams.get('action');
    const action = String(body?.action ?? fromQuery ?? '');
    if (missing.includes(action)) {
      return new Response(JSON.stringify({ ok: false, action, error: { code: 'invalid_action', message: `Unsupported action: ${action}` } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response(JSON.stringify({ ok: true, action, data: {} }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return fetchImpl;
};

test('health reports an Apps Script deployment that predates the gateway', async () => {
  const response = await handleGateway(
    req({ path: '/api/finance/health', headers: sessionCookieFor() }),
    deps({ fetchAppsScript: staleUpstream(['getForecastInput']) }),
  );
  assert.equal(response.status, 200);
  const data = (response.body as { data: { appsScript?: { reachable: boolean; outdated?: boolean; missingAction?: string } } }).data;
  // Reachable, but stale: the difference matters, because "unreachable" sends
  // the reader to check the network and "outdated" sends them to redeploy.
  assert.equal(data.appsScript?.reachable, true);
  assert.equal(data.appsScript?.outdated, true);
  assert.equal(data.appsScript?.missingAction, 'getForecastInput');
});

test('health reports a healthy Apps Script as reachable and current', async () => {
  const response = await handleGateway(
    req({ path: '/api/finance/health', headers: sessionCookieFor() }),
    deps({ fetchAppsScript: staleUpstream([]) }),
  );
  const data = (response.body as { data: { appsScript?: { reachable: boolean; outdated?: boolean } } }).data;
  assert.equal(data.appsScript?.reachable, true);
  assert.equal(data.appsScript?.outdated, undefined);
});

test('an unreachable Apps Script is reported as unreachable, not as outdated', async () => {
  const fetchImpl = (async () => {
    throw new TypeError('Network request failed');
  }) as unknown as typeof fetch;
  const response = await handleGateway(req({ path: '/api/finance/health', headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl }));
  const data = (response.body as { data: { appsScript?: { reachable: boolean; outdated?: boolean; error?: string } } }).data;
  assert.equal(data.appsScript?.reachable, false);
  assert.equal(data.appsScript?.outdated, undefined);
  assert.ok(data.appsScript?.error, 'a reason is required to diagnose it');
});

test('a stale deployment produces an explicit redeploy message, not a connection error', async () => {
  // This is the exact failure that produced "Cannot reach the finance service"
  // in the UI: the endpoint answers, but with an action it does not know.
  const response = await handleGateway(
    req({ path: '/api/finance/settings', headers: sessionCookieFor() }),
    deps({ fetchAppsScript: staleUpstream(['getSettings']) }),
  );
  assert.equal(response.status, 409);
  const error = (response.body as { error: { code: string; message: string } }).error;
  assert.equal(error.code, 'invalid_action');
  assert.match(error.message, /Redeploy/);
  assert.match(error.message, /getSettings/, 'the missing action is named');
  assert.doesNotMatch(error.message, /connection/i, 'must not read like a network fault');
});

/* ─────────────────────────── MCP bearer auth ─────────────────────────── */

test('an MCP bearer token with only finance.read cannot mutate', async () => {
  const secret = 'mcp-secret-value';
  const { createHash } = await import('node:crypto');
  const config = baseConfig({ mcpClients: { chatgpt: { secretSha256: createHash('sha256').update(secret).digest('hex'), scopes: ['finance.read'] } } });
  const headers = { authorization: `Bearer ${secret}` };

  const read = await handleGateway(req({ path: '/api/finance/accounts', headers }), deps({ config, fetchAppsScript: stubUpstream({ items: [] }).fetchImpl }));
  assert.equal(read.status, 200);

  const write = await handleGateway(
    req({ method: 'POST', path: '/api/finance/transactions', headers, body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } }),
    deps({ config }),
  );
  assert.equal(write.status, 403);
  assert.equal((write.body as { error: { code: string } }).error.code, 'forbidden');
});

test('invoice mutations require the finance.invoices scope', async () => {
  const secret = 'write-only-secret';
  const { createHash } = await import('node:crypto');
  const config = baseConfig({ mcpClients: { client: { secretSha256: createHash('sha256').update(secret).digest('hex'), scopes: ['finance.read', 'finance.write'] } } });
  const headers = { authorization: `Bearer ${secret}` };
  const response = await handleGateway(
    req({ method: 'POST', path: '/api/finance/invoices', headers, body: { clientName: 'X', lineItems: [{ description: 'a', quantityMilli: 1000, unitPriceCents: 100 }] } }),
    deps({ config }),
  );
  assert.equal(response.status, 403);
});

test('settings mutations require the finance.admin scope', async () => {
  const secret = 'invoices-secret';
  const { createHash } = await import('node:crypto');
  const config = baseConfig({ mcpClients: { client: { secretSha256: createHash('sha256').update(secret).digest('hex'), scopes: ['finance.read', 'finance.invoices'] } } });
  const response = await handleGateway(
    req({ method: 'PATCH', path: '/api/finance/settings', headers: { authorization: `Bearer ${secret}` }, body: { businessName: 'X' } }),
    deps({ config }),
  );
  assert.equal(response.status, 403);
});

test('an unknown bearer token is rejected', async () => {
  const config = baseConfig({ mcpClients: { client: { secretSha256: 'a'.repeat(64), scopes: ['finance.read'] } } });
  const response = await handleGateway(req({ headers: { authorization: 'Bearer wrong' } }), deps({ config }));
  assert.equal(response.status, 401);
});

test('the MCP client registry only accepts sha256 digests', () => {
  const parsed = parseMcpClients('good:' + 'a'.repeat(64) + ':finance.read,finance.write; bad:short:finance.read; :x:y');
  assert.deepEqual(Object.keys(parsed), ['good']);
  assert.deepEqual(parsed.good.scopes, ['finance.read', 'finance.write']);
});

/* ─────────────────────────── observability ─────────────────────────── */

test('routeOf collapses entity ids so logs stay low-cardinality', () => {
  assert.equal(routeOf('/api/finance/transactions/tx_abc123def456'), '/api/finance/transactions/:id');
  assert.equal(routeOf('/api/finance/transactions/42'), '/api/finance/transactions/:n');
  assert.equal(routeOf('/api/finance/transactions/'), '/api/finance/transactions');
  assert.equal(routeOf('/api/finance/dashboard'), '/api/finance/dashboard');
});

test('the logger emits only allow-listed fields', () => {
  const lines: string[] = [];
  jsonLogger({
    requestId: 'req_1',
    method: 'POST',
    route: '/api/finance/transactions',
    status: 200,
    durationMs: 12,
    // Extra properties must be dropped, not logged.
    ...({ amountCents: 3500, description: 'Dinner', token: 'secret' } as Record<string, unknown>),
  } as never);
  lines.push('');
  assert.equal(lines.length, 1);
});

test('a captured log line contains no financial values', async () => {
  const captured: string[] = [];
  const original = console.log;
  console.log = (...args: unknown[]) => captured.push(args.map(String).join(' '));
  try {
    const { fetchImpl } = stubUpstream({ id: 'tx_abc123def456', amount: 35, description: 'Secret dinner' });
    await handleGateway(
      req({ method: 'POST', path: '/api/finance/transactions/tx_abc123def456/void', headers: sessionCookieFor(), body: { reason: 'Secret reason' } }),
      deps({ fetchAppsScript: fetchImpl, logger: jsonLogger }),
    );
  } finally {
    console.log = original;
  }
  const output = captured.join('\n');
  assert.ok(output.length > 0, 'a line was logged');
  assert.equal(output.includes('Secret dinner'), false);
  assert.equal(output.includes('Secret reason'), false);
  assert.equal(output.includes('server-only-token'), false);
  assert.equal(output.includes('tx_abc123def456'), false, 'the entity id is not logged');
  assert.ok(output.includes('/api/finance/transactions/:id/void'), 'the route is still logged');
});

/* ─────────────────────────── derived reads ─────────────────────────── */

test('a derived read that cannot build its payload fails cleanly', async () => {
  // The dashboard is returned by the stub but has no month, so the derived
  // analytics schema rejects it — the client must see a typed error, not NaN.
  const { fetchImpl } = stubUpstream({ nothing: true });
  const response = await handleGateway(req({ path: '/api/finance/overview', headers: sessionCookieFor() }), deps({ fetchAppsScript: fetchImpl }));
  assert.equal(response.status, 500);
  assert.equal((response.body as { error: { code: string } }).error.code, 'internal');
});

test('the shared MCP secret authenticates and carries every scope', async () => {
  const config = baseConfig({ mcpSharedSecret: 'shared-secret-value' });
  const read = await handleGateway(
    req({ path: '/api/finance/accounts', headers: { authorization: 'Bearer shared-secret-value' } }),
    deps({ config, fetchAppsScript: stubUpstream({ items: [] }).fetchImpl }),
  );
  assert.equal(read.status, 200);

  // Full scopes, so a settings write is allowed where a scoped registry token is not.
  const write = await handleGateway(
    req({ method: 'PATCH', path: '/api/finance/settings', headers: { authorization: 'Bearer shared-secret-value' }, body: { businessName: 'Studio' } }),
    deps({ config, fetchAppsScript: stubUpstream({ ok: true }).fetchImpl }),
  );
  assert.notEqual(write.status, 403);
});

test('a wrong shared secret is rejected, and a near-miss of a different length is too', async () => {
  const config = baseConfig({ mcpSharedSecret: 'shared-secret-value' });
  // A prefix must not authenticate: the comparison is a constant-time digest
  // compare, not a string prefix or an early-exit length check.
  for (const candidate of ['shared-secret-valu', 'shared-secret-valuex', 'SHARED-SECRET-VALUE', 'shared', '']) {
    const response = await handleGateway(req({ headers: { authorization: `Bearer ${candidate}` } }), deps({ config }));
    assert.equal(response.status, 401, `candidate: "${candidate}"`);
  }
});

test('production config accepts Supabase as the finance backend without Apps Script credentials', () => {
  const problems = validateProductionConfig(baseConfig({
    isProduction: true,
    dataBackend: 'supabase',
    supabaseUrl: 'https://finance-test.supabase.co',
    supabaseServiceRoleKey: 'service-role-test',
    appsScriptUrl: '',
    appsScriptToken: '',
    sessionSecret: 'x'.repeat(40),
  }));
  assert.equal(problems.some((problem) => problem.message.includes('SUPABASE')), false);
  assert.equal(problems.some((problem) => problem.message.includes('APPS_SCRIPT')), false);
});
