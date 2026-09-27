import test from 'node:test';
import assert from 'node:assert/strict';
import { handleGateway } from '../../api/_lib/handler.ts';
import { createMemoryCache } from '../../api/_lib/memory-cache.ts';
import { createSessionToken } from '../../api/_lib/session.ts';
import type { GatewayConfig } from '../../api/_lib/config.ts';
import type { GatewayRequest } from '../../api/_lib/types.ts';
import { createFakePostgrest, accountFixture, transactionFixture, type FakeDatabase } from './fake-postgrest.ts';

const SECRET = 'test-secret';
const silent = () => undefined;

const config = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({
  appsScriptUrl: '',
  appsScriptToken: '',
  dataBackend: 'supabase',
  supabaseUrl: 'https://finance-test.supabase.co',
  supabaseServiceRoleKey: 'service-role-test',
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

const cookie = (): string => `finance_session=${createSessionToken({ sub: '1', email: 'owner@example.com', exp: Math.floor(Date.now() / 1000) + 3600 }, SECRET)}`;

const request = (path: string, over: Partial<GatewayRequest> = {}): GatewayRequest => ({
  method: 'GET',
  path,
  query: {},
  headers: { cookie: cookie() },
  ...over,
});

const month = new Date().toISOString().slice(0, 7);

/** A small but complete finance dataset: accounts, ledger, invoices, clients. */
function seeded(): FakeDatabase {
  return createFakePostgrest([
    accountFixture('Cash', 250_000) as never,
    accountFixture('Bank', 1_250_000) as never,
    accountFixture('Wallet', 0, 'USD') as never,
    transactionFixture('tx_in_1', { date: `${month}-02`, amount: 4_000, type: 'income', account: 'Bank', category: 'Freelance / Client', scope: 'business', description: 'Acme milestone' }) as never,
    transactionFixture('tx_out_1', { date: `${month}-05`, amount: 1_200, type: 'expense', account: 'Bank', category: 'Groceries', description: 'Market' }) as never,
    transactionFixture('tx_out_2', { date: `${month}-08`, amount: 300, type: 'expense', account: 'Cash', category: 'Transport', description: 'Taxi' }) as never,
    {
      kind: 'pending', id: 'pend_1', date: `${month}-01`, account: null, currency: 'EUR', status: 'open', search_text: 'acme',
      data: { id: 'pend_1', client: 'Acme', amountCents: 80_000, currency: 'EUR', status: 'open', addedAt: `${month}-01`, daysWaiting: 10, priority: 'high', syncVersion: 1 },
    } as never,
    {
      kind: 'debt', id: 'debt_1', date: null, currency: 'EUR', status: 'active', search_text: 'bank loan',
      data: { id: 'debt_1', creditor: 'Bank of Albania', type: 'personal', originalAmountCents: 500_000, remainingAmountCents: 200_000, interestRate: 4, minimumPaymentCents: 25_000, status: 'active', percentagePaid: 60, priority: 'normal', payments: [], syncVersion: 1 },
    } as never,
    {
      kind: 'client', id: 'client_1', search_text: 'acme labs',
      data: { id: 'client_1', name: 'Acme Labs', company: 'Acme BV', defaultCurrency: 'EUR', createdAt: '2026-01-04T00:00:00.000Z', updatedAt: '2026-01-04T00:00:00.000Z', syncVersion: 1 },
    } as never,
    {
      kind: 'invoice', id: 'inv_1', ref: 'INV-0001', date: `${month}-01`, currency: 'EUR', status: 'sent', search_text: 'inv-0001 acme labs',
      data: { id: 'inv_1', invoiceNumber: 'INV-0001', clientId: 'client_1', clientName: 'Acme Labs', currency: 'EUR', status: 'sent', issueDate: `${month}-01`, dueDate: `${month}-20`, lineItems: [{ id: 'li_1', description: 'Milestone', quantityMilli: 1_000, unitPriceCents: 200_000, taxRateBasisPoints: 0, lineTotalCents: 200_000 }], subtotalCents: 200_000, taxCents: 0, discountCents: 0, totalCents: 200_000, amountPaidCents: 0, remainingCents: 200_000, createdAt: `${month}-01T09:00:00.000Z`, updatedAt: `${month}-01T09:00:00.000Z`, source: 'web', syncVersion: 1, payments: [] },
    } as never,
    { kind: 'budget', id: 'singleton', sync_version: 1, data: { month, protectedReserveCents: 50_000, categories: [{ name: 'Groceries', limitCents: 200_000, spentCents: 0 }], syncVersion: 1 } } as never,
    { kind: 'car-goal', id: 'singleton', sync_version: 1, data: { currentCents: 100_000, targetCents: 500_000, minimumMonthlyCents: 50_000, syncVersion: 1 } } as never,
    { kind: 'settings', id: 'singleton', sync_version: 1, data: { ownerName: 'Enis', businessName: 'Studio', invoicePrefix: 'INV', invoiceNextNumber: 2, defaultCurrency: 'EUR', defaultInvoiceDueDays: 14, locale: 'en', syncVersion: 1 } } as never,
  ]);
}

const call = async (db: FakeDatabase, path: string, over: Partial<GatewayRequest> = {}) => {
  const response = await handleGateway(request(path, over), {
    config: config(),
    fetchAppsScript: db.fetch,
    cache: createMemoryCache(),
    logger: silent,
  });
  return response;
};

test('health reports the Supabase backend as configured and reachable', async () => {
  const db = seeded();
  const response = await call(db, '/api/finance/health');
  assert.equal(response.status, 200);
  const data = (response.body as { data: Record<string, unknown> }).data;
  assert.equal(data.backend, 'supabase');
  assert.equal(data.financeConfigured, true);
  assert.deepEqual(data.supabase, { reachable: true });
  assert.equal(data.appsScript, undefined, 'Apps Script is not probed when it is not the backend');
  assert.equal(data.writesEnabled, true);
});

test('dashboard is served from the database with real totals', async () => {
  const db = seeded();
  const response = await call(db, '/api/finance/dashboard');
  assert.equal(response.status, 200);
  const data = (response.body as { data: Record<string, never> }).data as unknown as {
    asOf: string; month: string; totalBalance: Record<string, number>; monthlyIncome: Record<string, number>;
    monthlySpending: Record<string, number>; pendingByCurrency: Record<string, number>; debtTotalCents: number;
    carFund: { targetCents: number }; recentTransactions: { id: string }[]; analytics: { incomeYtdCents: number };
  };
  assert.equal(data.month, month);
  assert.equal(data.totalBalance.EUR, 1_500_000);
  assert.equal(data.monthlyIncome.EUR, 400_000);
  assert.equal(data.monthlySpending.EUR, 150_000);
  assert.equal(data.pendingByCurrency.EUR, 80_000);
  assert.equal(data.debtTotalCents, 200_000);
  assert.equal(data.carFund.targetCents, 500_000);
  assert.equal(data.analytics.incomeYtdCents, 400_000);
  assert.deepEqual(data.recentTransactions.map((row) => row.id).sort(), ['tx_in_1', 'tx_out_1', 'tx_out_2']);
});

test('every read segment answers from the database', async () => {
  const db = seeded();
  const segments = [
    ['/api/finance/accounts', 'items'],
    ['/api/finance/transactions', 'facets'],
    ['/api/finance/pending', 'items'],
    ['/api/finance/debts', 'items'],
    ['/api/finance/budget', 'categories'],
    ['/api/finance/car-goal', 'targetCents'],
    ['/api/finance/analytics', 'incomeYtdCents'],
    ['/api/finance/clients', 'items'],
    ['/api/finance/invoices', 'totals'],
    ['/api/finance/recurring', 'items'],
    ['/api/finance/settings', 'businessName'],
    ['/api/finance/audit', 'items'],
  ] as const;
  for (const [path, field] of segments) {
    const response = await call(db, path);
    assert.equal(response.status, 200, `${path} must answer 200`);
    const data = (response.body as { data: Record<string, unknown> }).data;
    assert.ok(field in data, `${path} must return ${field}`);
  }
});

test('overview, analytics-live and forecast compose without extra round trips', async () => {
  const db = seeded();
  for (const path of ['/api/finance/overview', '/api/finance/analytics-live', '/api/finance/forecast']) {
    const before = db.calls.length;
    const response = await call(db, path);
    assert.equal(response.status, 200, `${path} must answer 200`);
    const data = (response.body as { data: Record<string, unknown> }).data;
    assert.ok(Object.keys(data).length > 3, `${path} must return a composed payload`);
    // Every input is fetched concurrently, so the cost is one round trip's
    // latency, not the sum of them. The ceiling only guards against a fan-out.
    assert.ok(db.calls.length - before < 16, `${path} made ${db.calls.length - before} database calls`);
  }
  const overview = (await call(db, '/api/finance/overview')).body as { data: { balances: Record<string, number>; budgetHealth: { spentCents: number } } };
  assert.equal(overview.data.balances.EUR, 1_500_000);
  assert.equal(overview.data.budgetHealth.spentCents, 120_000);
});

test('search is answered by the database and covers the searchable collections', async () => {
  const db = seeded();
  const response = await call(db, '/api/finance/search', { query: { q: 'acme' } });
  assert.equal(response.status, 200);
  const data = (response.body as { data: { query: string; total: number; groups: { kind: string; items: { title: string }[] }[] } }).data;
  assert.equal(data.query, 'acme');
  const kinds = data.groups.map((group) => group.kind);
  assert.ok(kinds.includes('transaction'));
  assert.ok(kinds.includes('invoice'));
  assert.ok(kinds.includes('client'));
  assert.ok(data.groups.find((group) => group.kind === 'transaction')!.items.some((item) => item.title === 'Acme milestone'));

  const empty = (await call(db, '/api/finance/search', { query: { q: '  ' } })).body as { data: { total: number } };
  assert.equal(empty.data.total, 0);
});

test('a transaction write flows through the gateway and moves the balance', async () => {
  const db = seeded();
  const response = await call(db, '/api/finance/transactions', {
    method: 'POST',
    headers: { cookie: cookie(), 'content-type': 'application/json' },
    body: { type: 'expense', amountCents: 25_000, currency: 'EUR', date: `${month}-10`, description: 'Fuel', account: 'Cash', category: 'Transport', scope: 'personal', idempotencyKey: 'gateway-write-1' },
  });
  assert.equal(response.status, 200);
  const body = response.body as { ok: boolean; entity: { id: string; amount: number }; replayed: boolean };
  assert.equal(body.ok, true);
  assert.equal(body.entity.amount, 250);
  assert.equal(body.replayed, false);
  assert.equal(db.balance('Cash'), 225_000);
  assert.equal(db.rows('audit').filter((row) => row.data.entityType === 'transaction').length, 1);

  // The same request again replays instead of double-posting.
  const replay = (await call(db, '/api/finance/transactions', {
    method: 'POST',
    headers: { cookie: cookie(), 'content-type': 'application/json' },
    body: { type: 'expense', amountCents: 25_000, currency: 'EUR', date: `${month}-10`, description: 'Fuel', account: 'Cash', category: 'Transport', scope: 'personal', idempotencyKey: 'gateway-write-1' },
  })).body as { entity: { id: string }; replayed: boolean };
  assert.equal(replay.replayed, true);
  assert.equal(replay.entity.id, body.entity.id);
  assert.equal(db.balance('Cash'), 225_000);
  assert.equal(db.count('transaction'), 4);
});

test('a stale edit is refused with version_conflict through the public API', async () => {
  const db = seeded();
  const conflict = (await call(db, '/api/finance/transactions/tx_out_1', {
    method: 'PATCH',
    headers: { cookie: cookie(), 'content-type': 'application/json' },
    body: { expectedSyncVersion: 99, description: 'Renamed' },
  }));
  assert.equal(conflict.status, 409);
  assert.equal((conflict.body as { error: { code: string } }).error.code, 'version_conflict');
  assert.equal(db.data('transaction', 'tx_out_1')?.description, 'Market');
});

test('writes are refused when FINANCE_WRITES_ENABLED is off', async () => {
  const db = seeded();
  const response = await handleGateway(request('/api/finance/transactions', {
    method: 'POST',
    headers: { cookie: cookie(), 'content-type': 'application/json' },
    body: { type: 'expense', amountCents: 1_000, date: `${month}-10`, description: 'x', account: 'Cash' },
  }), { config: config({ writesEnabled: false }), fetchAppsScript: db.fetch, cache: createMemoryCache(), logger: silent });
  assert.equal(response.status, 503);
  assert.equal((response.body as { error: { code: string } }).error.code, 'writes_disabled');
  assert.equal(db.balance('Cash'), 250_000);
});

test('a production Supabase deployment without credentials fails closed', async () => {
  const db = seeded();
  const response = await handleGateway(request('/api/finance/dashboard'), {
    config: config({ isProduction: true, supabaseUrl: '', supabaseServiceRoleKey: '', sessionSecret: 'x'.repeat(40) }),
    fetchAppsScript: db.fetch,
    cache: createMemoryCache(),
    logger: silent,
  });
  assert.equal(response.status, 503);
  assert.equal((response.body as { error: { code: string } }).error.code, 'config_missing');
  assert.match((response.body as { error: { message: string } }).error.message, /SUPABASE/);
});
