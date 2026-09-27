import test from 'node:test';
import assert from 'node:assert/strict';
import { callSupabaseRead, callSupabaseWrite, probeSupabase, searchSupabase } from '../../api/_lib/supabase.ts';
import { loadConfig, type GatewayConfig } from '../../api/_lib/config.ts';
import { createFakePostgrest, accountFixture, transactionFixture, type FakeDatabase } from './fake-postgrest.ts';
import { ERROR_STATUS, ErrorCodeSchema } from '../../packages/validation/src/errors.ts';

const config = (overrides: Partial<GatewayConfig> = {}): GatewayConfig => ({
  ...loadConfig({}),
  dataBackend: 'supabase',
  supabaseUrl: 'https://finance-test.supabase.co',
  supabaseServiceRoleKey: 'service-role-test',
  appsScriptUrl: '',
  appsScriptToken: '',
  ownerEmail: 'owner@example.com',
  googleClientId: 'client-id',
  sessionSecret: 'x'.repeat(40),
  writesEnabled: true,
  isProduction: false,
  ...overrides,
});

const call = (
  action: string,
  body: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => callSupabaseWrite(
  { action: action as Parameters<typeof callSupabaseWrite>[0]['action'], actor: 'owner', source: 'web', requestId: 'req_test', body },
  config(),
  (extra.fetch as typeof fetch) ?? ((globalThis.fetch as unknown) as typeof fetch),
);

const read = (segment: string, params: Record<string, string> = {}, db: FakeDatabase) => callSupabaseRead(segment, params, config(), db.fetch);

const rejects = async (promise: Promise<unknown>, code: string, message?: RegExp): Promise<void> => {
  await assert.rejects(promise, (error: unknown) => {
    const actual = (error as { code?: string }).code;
    assert.equal(actual, code, `expected ${code}, got ${actual}: ${(error as Error).message}`);
    if (message) assert.match((error as Error).message, message);
    return true;
  });
};

const income = (overrides: Record<string, unknown> = {}) => ({
  type: 'income', amountCents: 2_500, currency: 'EUR', date: '2026-09-27', description: 'Client payment',
  account: 'Cash', category: 'Freelance / Client', scope: 'business', ...overrides,
});

/* ─────────────────────────── reads ─────────────────────────── */

test('accounts read returns the imported balance snapshot in source order', async () => {
  const db = createFakePostgrest([
    accountFixture('Bank', 500_000) as never,
    accountFixture('Cash', 10_000) as never,
  ]);
  db.rows('account').forEach((row, index) => { row.position = index; });
  const result = (await read('accounts', {}, db)) as { items: { name: string; balanceCents: number }[] };
  assert.deepEqual(result.items.map((item) => item.name), ['Bank', 'Cash']);
  assert.equal(result.items[1].balanceCents, 10_000);
});

test('transactions read paginates, counts exactly and returns database-side facets', async () => {
  const db = createFakePostgrest([
    transactionFixture('tx_1', { date: '2026-09-01', amount: 10, type: 'income', account: 'Cash', category: 'Freelance / Client' }) as never,
    transactionFixture('tx_2', { date: '2026-08-20', amount: 20, type: 'expense', account: 'Bank', category: 'Groceries' }) as never,
    transactionFixture('tx_3', { date: '2026-08-05', amount: 30, type: 'expense', account: 'Bank', category: 'Groceries' }) as never,
  ]);
  const first = (await read('transactions', { page: '1', pageSize: '2' }, db)) as {
    items: { id: string }[]; total: number; page: number; pageSize: number;
    facets: { accounts: string[]; categories: string[]; types: string[]; months: string[] };
  };
  assert.equal(first.total, 3);
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, 2);
  assert.deepEqual(first.items.map((item) => item.id), ['tx_1', 'tx_2']);
  assert.deepEqual(first.facets.accounts, ['Bank', 'Cash']);
  assert.deepEqual(first.facets.categories, ['Freelance / Client', 'Groceries']);
  assert.deepEqual(first.facets.types, ['expense', 'income']);
  // Newest month first, like the Sheets read.
  assert.deepEqual(first.facets.months, ['2026-09', '2026-08']);

  const second = (await read('transactions', { page: '2', pageSize: '2' }, db)) as { items: { id: string }[]; total: number };
  assert.deepEqual(second.items.map((item) => item.id), ['tx_3']);
  assert.equal(second.total, 3);
});

test('transactions read filters by month, account, category, type, scope, range and search', async () => {
  const db = createFakePostgrest([
    transactionFixture('tx_1', { date: '2026-09-01', amount: 10, type: 'income', account: 'Cash', category: 'Freelance / Client', scope: 'business' }) as never,
    transactionFixture('tx_2', { date: '2026-08-20', amount: 20, type: 'expense', account: 'Bank', category: 'Groceries', description: 'Market' }) as never,
  ]);
  const byMonth = (await read('transactions', { month: '2026-08' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byMonth.items.map((item) => item.id), ['tx_2']);
  const byAccount = (await read('transactions', { account: 'Cash' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byAccount.items.map((item) => item.id), ['tx_1']);
  const byCategory = (await read('transactions', { category: 'Groceries' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byCategory.items.map((item) => item.id), ['tx_2']);
  const byType = (await read('transactions', { type: 'income' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byType.items.map((item) => item.id), ['tx_1']);
  const byScope = (await read('transactions', { scope: 'business' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byScope.items.map((item) => item.id), ['tx_1']);
  const byRange = (await read('transactions', { startDate: '2026-08-01', endDate: '2026-08-31' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byRange.items.map((item) => item.id), ['tx_2']);
  const bySearch = (await read('transactions', { search: 'market' }, db)) as { items: { id: string }[] };
  assert.deepEqual(bySearch.items.map((item) => item.id), ['tx_2']);
  const byId = (await read('transactions', { id: 'tx_1' }, db)) as { items: { id: string }[] };
  assert.deepEqual(byId.items.map((item) => item.id), ['tx_1']);
});

test('transactions search escapes LIKE wildcards instead of matching everything', async () => {
  const db = createFakePostgrest([
    transactionFixture('tx_1', { date: '2026-09-01', amount: 10, type: 'income', description: '100% bonus' }) as never,
    transactionFixture('tx_2', { date: '2026-09-02', amount: 20, type: 'expense', description: 'Plain expense' }) as never,
  ]);
  const literal = (await read('transactions', { search: '100%' }, db)) as { items: { id: string }[] };
  assert.deepEqual(literal.items.map((item) => item.id), ['tx_1']);
  const underscore = (await read('transactions', { search: 'pl_ain' }, db)) as { items: { id: string }[] };
  assert.deepEqual(underscore.items, []);
});

test('dashboard reads a bounded ledger window instead of the whole history', async () => {
  const db = createFakePostgrest([
    accountFixture('Cash', 10_000) as never,
    transactionFixture('tx_now', { date: '2026-09-20', amount: 250, type: 'income', account: 'Cash', scope: 'business' }) as never,
    transactionFixture('tx_old', { date: '2020-01-05', amount: 999, type: 'income', account: 'Cash' }) as never,
  ]);
  const dashboard = (await read('dashboard', {}, db)) as {
    asOf: string; month: string; totalBalance: Record<string, number>; monthlyIncome: Record<string, number>;
    recentTransactions: { id: string }[]; analytics: { incomeYtdCents: number; averageSixMonthIncomeCents: number };
  };
  assert.equal(dashboard.totalBalance.EUR, 10_000);
  assert.equal(dashboard.monthlyIncome.EUR, 25_000);
  assert.equal(dashboard.recentTransactions[0].id, 'tx_now');
  // The 2020 row is outside the six-month window, so it is neither fetched nor counted.
  assert.equal(dashboard.analytics.incomeYtdCents, 25_000);
  const ledgerReads = db.callsTo('/finance_entities').filter((entry) => entry.url.includes('date=gte'));
  assert.equal(ledgerReads.length, 1);
});

test('budget reports the current month and recomputes spending from the ledger', async () => {
  const month = new Date().toISOString().slice(0, 7);
  const db = createFakePostgrest([
    transactionFixture('tx_1', { date: `${month}-04`, amount: 120, type: 'expense', category: 'Groceries' }) as never,
    transactionFixture('tx_2', { date: `${month}-06`, amount: 30, type: 'refund', category: 'Groceries' }) as never,
    transactionFixture('tx_3', { date: `${month}-07`, amount: 999, type: 'expense', category: 'Travel' }) as never,
    {
      kind: 'budget', id: 'singleton', data: { month: '2020-01', protectedReserveCents: 5_000, categories: [{ name: 'Groceries', limitCents: 30_000, spentCents: 0 }], syncVersion: 4 },
    } as never,
  ]);
  const budget = (await read('budget', {}, db)) as { month: string; protectedReserveCents: number; categories: { name: string; limitCents: number; spentCents: number }[]; syncVersion: number };
  assert.equal(budget.month, month);
  assert.equal(budget.protectedReserveCents, 5_000);
  assert.equal(budget.syncVersion, 4);
  assert.deepEqual(budget.categories, [{ name: 'Groceries', limitCents: 30_000, spentCents: 9_000 }]);
  // Only the budgeted category and the current month are read.
  const scoped = db.callsTo('/finance_entities').find((entry) => entry.url.includes('category=in'));
  assert.ok(scoped, 'the spending read must filter by category in the database');
  assert.ok(scoped?.url.includes(`date.gte.${month}-01`));
});

test('debts derive percentagePaid instead of trusting a stale stored value', async () => {
  const db = createFakePostgrest([
    {
      kind: 'debt', id: 'debt_1', account: null, currency: 'EUR', status: 'active',
      data: { id: 'debt_1', creditor: 'Bank', type: 'personal', originalAmountCents: 100_000, remainingAmountCents: 25_000, interestRate: 0, minimumPaymentCents: 0, status: 'active', percentagePaid: 0, priority: 'normal', payments: [], syncVersion: 1 },
    } as never,
  ]);
  const debts = (await read('debts', {}, db)) as { items: { percentagePaid: number }[] };
  assert.equal(debts.items[0].percentagePaid, 75);
});

test('pending recomputes daysWaiting for every row', async () => {
  const db = createFakePostgrest([
    {
      kind: 'pending', id: 'pend_1', date: '2026-01-01', currency: 'EUR', status: 'open',
      data: { id: 'pend_1', client: 'Acme', amountCents: 500, currency: 'EUR', status: 'open', addedAt: '2026-01-01', daysWaiting: 0, priority: 'normal', syncVersion: 1 },
    } as never,
  ]);
  const pending = (await read('pending', {}, db)) as { items: { daysWaiting: number }[] };
  assert.ok(pending.items[0].daysWaiting > 200);
});

test('invoices read orders by issue date, paginates and totals the returned page', async () => {
  const invoice = (id: string, number: string, issueDate: string, totalCents: number, paidCents: number, status = 'sent') => ({
    kind: 'invoice', id, ref: number, date: issueDate, currency: 'EUR', status, search_text: `${number} acme`.toLowerCase(),
    data: { id, invoiceNumber: number, clientId: 'client_1', clientName: 'Acme', currency: 'EUR', status, issueDate, dueDate: issueDate, lineItems: [], subtotalCents: totalCents, taxCents: 0, discountCents: 0, totalCents, amountPaidCents: paidCents, remainingCents: totalCents - paidCents, createdAt: `${issueDate}T09:00:00.000Z`, updatedAt: `${issueDate}T09:00:00.000Z`, source: 'web', syncVersion: 1, payments: [] },
  });
  const db = createFakePostgrest([invoice('inv_1', 'INV-0001', '2026-08-01', 10_000, 0) as never, invoice('inv_2', 'INV-0002', '2026-09-01', 20_000, 20_000, 'paid') as never, invoice('inv_3', 'INV-0003', '2026-07-01', 5_000, 0) as never]);
  const page1 = (await read('invoices', { page: '1', pageSize: '2' }, db)) as { items: { invoiceNumber: string }[]; total: number; totals: Record<string, number> };
  assert.deepEqual(page1.items.map((item) => item.invoiceNumber), ['INV-0002', 'INV-0001']);
  assert.equal(page1.total, 3);
  assert.deepEqual(page1.totals, { billedCents: 30_000, paidCents: 20_000, outstandingCents: 10_000 });

  const byStatus = (await read('invoices', { status: 'paid' }, db)) as { items: { invoiceNumber: string }[] };
  assert.deepEqual(byStatus.items.map((item) => item.invoiceNumber), ['INV-0002']);
  const bySearch = (await read('invoices', { search: 'acme' }, db)) as { total: number };
  assert.equal(bySearch.total, 3);
});

test('settings merge over the defaults and clamp out-of-range stored values', async () => {
  const db = createFakePostgrest([
    { kind: 'settings', id: 'singleton', data: { businessName: 'Studio', invoicePrefix: 'gs-', invoiceNextNumber: 0, defaultInvoiceDueDays: 9_999, defaultCurrency: 'GBP', locale: 'SQ', taxReservePercent: 12 } } as never,
  ]);
  const settings = (await read('settings', {}, db)) as Record<string, unknown>;
  assert.equal(settings.businessName, 'Studio');
  assert.equal(settings.invoicePrefix, 'gs-');
  assert.equal(settings.invoiceNextNumber, 1);
  assert.equal(settings.defaultInvoiceDueDays, 365);
  assert.equal(settings.defaultCurrency, 'EUR');
  assert.equal(settings.locale, 'sq');
  assert.equal(settings.ownerName, '');
  assert.equal(settings.driveReceiptFolderId, '');
});

test('audit read is newest-first, defaults to 50 and applies filters before the limit', async () => {
  const entry = (id: string, entityId: string, entityType: string, minutes: number) => ({
    kind: 'audit', id, entity_id: entityId, entity_type: entityType, sort_at: `2026-09-27T10:${String(minutes).padStart(2, '0')}:00.000Z`, search_text: '',
    data: { id, entityType, entityId, action: 'update', at: `2026-09-27T10:${String(minutes).padStart(2, '0')}:00.000Z`, actor: 'owner', source: 'web' },
  });
  const db = createFakePostgrest([entry('aud_1', 'tx_1', 'transaction', 1) as never, entry('aud_2', 'tx_1', 'transaction', 2) as never, entry('aud_3', 'tx_2', 'transaction', 3) as never]);
  const all = (await read('audit', {}, db)) as { items: { id: string }[]; total: number };
  assert.deepEqual(all.items.map((item) => item.id), ['aud_3', 'aud_2', 'aud_1']);
  assert.equal(all.total, 3);
  const filtered = (await read('audit', { entityId: 'tx_1', limit: '1' }, db)) as { items: { id: string }[]; total: number };
  assert.deepEqual(filtered.items.map((item) => item.id), ['aud_2']);
  assert.equal(filtered.total, 2);
  const byType = (await read('audit', { entityType: 'invoice' }, db)) as { items: unknown[]; total: number };
  assert.equal(byType.total, 0);
});

test('search is answered from the database with the public group contract', async () => {
  const db = createFakePostgrest([
    transactionFixture('tx_1', { date: '2026-09-01', amount: 10, type: 'income', description: 'Acme milestone' }) as never,
    {
      kind: 'client', id: 'client_1', search_text: 'acme labs',
      data: { id: 'client_1', name: 'Acme Labs', company: 'Acme BV', defaultCurrency: 'EUR', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', syncVersion: 1 },
    } as never,
  ]);
  const result = (await searchSupabase('acme', 20, config(), db.fetch)) as { query: string; total: number; truncated: boolean; groups: { kind: string; items: Record<string, unknown>[] }[] };
  assert.equal(result.query, 'acme');
  assert.equal(result.total, 2);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.groups.map((group) => group.kind), ['transaction', 'client']);
  assert.equal(result.groups[0].items[0].title, 'Acme milestone');
  assert.equal(result.groups[0].items[0].amountCents, 1_000);
  const empty = await searchSupabase('   ', 20, config(), db.fetch);
  assert.deepEqual(empty, { query: '', total: 0, truncated: false, groups: [] });
});

test('health probe reports reachability and missing configuration', async () => {
  const db = createFakePostgrest();
  assert.deepEqual(await probeSupabase(config(), db.fetch), { reachable: true });
  const missing = await probeSupabase(config({ supabaseServiceRoleKey: '' }), db.fetch);
  assert.equal(missing.reachable, false);
  assert.match(String(missing.error), /SUPABASE_SERVICE_ROLE_KEY/);
});

/* ─────────────────────────── transaction writes and balances ─────────────────────────── */

test('income, expense, refund and transfer move balances with integer cents', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never, accountFixture('Bank', 50_000) as never]);
  await call('transactions:create', income({ amountCents: 2_500 }), { fetch: db.fetch });
  assert.equal(db.balance('Cash'), 12_500);

  await call('transactions:create', income({ type: 'expense', amountCents: 3_500, account: 'Cash', scope: 'personal' }), { fetch: db.fetch });
  assert.equal(db.balance('Cash'), 9_000);

  await call('transactions:create', income({ type: 'refund', amountCents: 500, account: 'Cash' }), { fetch: db.fetch });
  assert.equal(db.balance('Cash'), 9_500);

  await call('transactions:create', income({ type: 'transfer', amountCents: 1_500, account: 'Cash', destinationAccount: 'Bank' }), { fetch: db.fetch });
  assert.equal(db.balance('Cash'), 8_000);
  assert.equal(db.balance('Bank'), 51_500);
});

test('a currency exchange moves the source amount out and the destination amount in', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never, accountFixture('Wallet', 0, 'USD') as never]);
  await call('transactions:create', income({
    type: 'currencyExchange', amountCents: 10_000, currency: 'EUR', account: 'Cash',
    destinationAccount: 'Wallet', destinationCurrency: 'USD', destinationAmountCents: 11_000, appliedRate: 1.1,
  }), { fetch: db.fetch });
  assert.equal(db.balance('Cash', 'EUR'), 0);
  assert.equal(db.balance('Wallet', 'USD'), 11_000);
});

test('a transfer to itself and an exchange without destination details are rejected', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  await rejects(call('transactions:create', income({ type: 'transfer', amountCents: 100, destinationAccount: 'cash' }), { fetch: db.fetch }), 'validation_failed', /must differ/i);
  await rejects(call('transactions:create', income({ type: 'currencyExchange', amountCents: 100, destinationAccount: 'Bank' }), { fetch: db.fetch }), 'validation_failed', /received|change currency/i);
  assert.equal(db.balance('Cash'), 10_000);
  assert.equal(db.count('transaction'), 0);
});

test('updating a transaction reverses the old effect and applies the new one exactly once', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never, accountFixture('Bank', 50_000) as never]);
  const created = (await call('transactions:create', income({ amountCents: 2_000 }), { fetch: db.fetch })) as { entity: { id: string; syncVersion: number } };
  assert.equal(db.balance('Cash'), 12_000);

  const amountChanged = (await call('transactions:update', { id: created.entity.id, expectedSyncVersion: 1, amountCents: 5_000 }, { fetch: db.fetch })) as { entity: { syncVersion: number } };
  assert.equal(db.balance('Cash'), 15_000, 'the old +2000 effect must be reversed, not added to');
  assert.equal(amountChanged.entity.syncVersion, 2);

  await call('transactions:update', { id: created.entity.id, expectedSyncVersion: 2, account: 'Bank' }, { fetch: db.fetch });
  assert.equal(db.balance('Cash'), 10_000, 'moving the transaction must return the money to Cash');
  assert.equal(db.balance('Bank'), 55_000);
});

test('voiding a transaction reverses its effect and keeps the row for history', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('transactions:create', income({ amountCents: 4_000 }), { fetch: db.fetch })) as { entity: { id: string } };
  assert.equal(db.balance('Cash'), 14_000);
  const voided = (await call('transactions:void', { id: created.entity.id, expectedSyncVersion: 1, reason: 'duplicate entry' }, { fetch: db.fetch })) as { entity: { status: string; syncVersion: number } };
  assert.equal(voided.entity.status, 'void');
  assert.equal(db.balance('Cash'), 10_000);
  assert.equal(db.count('transaction'), 1);
  const audit = db.rows('audit').find((row) => row.data.action === 'void');
  assert.equal(audit?.data.summary, 'duplicate entry');
});

test('a write against an account that does not exist is refused and applies nothing', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  await rejects(call('transactions:create', income({ account: 'Ghost' }), { fetch: db.fetch }), 'validation_failed', /does not exist/i);
  assert.equal(db.balance('Cash'), 10_000);
  assert.equal(db.count('transaction'), 0, 'a refused write must not leave a transaction row behind');
  assert.equal(db.count('audit'), 0, 'a refused write must not be audited as applied');
});

test('money never accumulates floating point error', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 0) as never]);
  for (let index = 0; index < 10; index += 1) {
    await call('transactions:create', income({ amountCents: 10, date: `2026-09-0${index + 1}` }), { fetch: db.fetch });
  }
  assert.equal(db.balance('Cash'), 100);
  const created = await call('transactions:create', income({ amountCents: 123_456_789, date: '2026-09-20' }), { fetch: db.fetch }) as { entity: { amount: number } };
  assert.equal(created.entity.amount, 1_234_567.89);
  assert.equal(db.balance('Cash'), 123_456_889);
});

/* ─────────────────────────── optimistic concurrency ─────────────────────────── */

test('a stale expectedSyncVersion is a version_conflict, not a silent overwrite', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('transactions:create', income({ amountCents: 1_000 }), { fetch: db.fetch })) as { entity: { id: string } };
  await call('transactions:update', { id: created.entity.id, expectedSyncVersion: 1, description: 'First edit' }, { fetch: db.fetch });
  await rejects(
    call('transactions:update', { id: created.entity.id, expectedSyncVersion: 1, description: 'Stale edit' }, { fetch: db.fetch }),
    'version_conflict',
  );
  assert.equal(db.data('transaction', created.entity.id)?.description, 'First edit');
  assert.equal(db.balance('Cash'), 11_000);
});

test('a mutation without expectedSyncVersion is refused for every entity kind', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const client = (await call('clients:create', { name: 'Acme' }, { fetch: db.fetch })) as { entity: { id: string } };
  await rejects(call('clients:update', { id: client.entity.id, name: 'Acme 2' }, { fetch: db.fetch }), 'validation_failed', /expectedSyncVersion/);
  await rejects(call('car-goal:update', { targetCents: 1_000 }, { fetch: db.fetch }), 'validation_failed', /expectedSyncVersion/);
  await rejects(call('settings:update', { businessName: 'X' }, { fetch: db.fetch }), 'validation_failed', /expectedSyncVersion/);
  const pending = (await call('pending:create', { client: 'Acme', amountCents: 1_000, addedAt: '2026-09-01' }, { fetch: db.fetch })) as { entity: { id: string } };
  await rejects(call('pending:update', { id: pending.entity.id, note: 'x' }, { fetch: db.fetch }), 'validation_failed', /expectedSyncVersion/);
});

test('an edit that turns a transfer into a self-transfer is rejected on the merged row', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never, accountFixture('Bank', 50_000) as never]);
  const created = (await call('transactions:create', income({ type: 'transfer', amountCents: 1_000, destinationAccount: 'Bank' }), { fetch: db.fetch })) as { entity: { id: string } };
  await rejects(
    call('transactions:update', { id: created.entity.id, expectedSyncVersion: 1, destinationAccount: 'Cash' }, { fetch: db.fetch }),
    'validation_failed',
    /must differ/i,
  );
  assert.equal(db.balance('Cash'), 9_000);
  assert.equal(db.balance('Bank'), 51_000);
});

/* ─────────────────────────── idempotency ─────────────────────────── */

test('the same key replays the first response and never repeats the financial effect', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const body = { ...income({ amountCents: 1_000 }), idempotencyKey: 'idem-replay-001' };
  const first = await call('transactions:create', body, { fetch: db.fetch });
  const second = await call('transactions:create', body, { fetch: db.fetch });
  assert.equal(first.replayed, false);
  assert.equal(second.replayed, true);
  assert.deepEqual(second.entity, first.entity);
  assert.equal(db.count('transaction'), 1);
  assert.equal(db.balance('Cash'), 11_000);
});

test('the same key with a different payload or action is a duplicate_request', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  await call('transactions:create', { ...income({ amountCents: 1_000 }), idempotencyKey: 'idem-conflict-1' }, { fetch: db.fetch });
  await rejects(
    call('transactions:create', { ...income({ amountCents: 2_000 }), idempotencyKey: 'idem-conflict-1' }, { fetch: db.fetch }),
    'duplicate_request',
  );
  const existing = (await call('transactions:create', income({ amountCents: 900 }), { fetch: db.fetch })) as { entity: { id: string } };
  await rejects(
    call('transactions:void', { id: existing.entity.id, expectedSyncVersion: 1, idempotencyKey: 'idem-conflict-1' }, { fetch: db.fetch }),
    'duplicate_request',
    /different request/i,
  );
  assert.equal(db.balance('Cash'), 11_900);
});

test('a key reordered in the body is the same request, not a conflict', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const first = await call('transactions:create', { type: 'income', amountCents: 1_000, date: '2026-09-27', account: 'Cash', idempotencyKey: 'idem-order-1', description: 'X', category: 'Other', scope: 'personal' }, { fetch: db.fetch });
  const second = await call('transactions:create', { scope: 'personal', category: 'Other', description: 'X', account: 'Cash', date: '2026-09-27', amountCents: 1_000, type: 'income', idempotencyKey: 'idem-order-1' }, { fetch: db.fetch });
  assert.equal(second.replayed, true);
  assert.deepEqual(second.entity, first.entity);
  assert.equal(db.count('transaction'), 1);
});

test('a failed attempt leaves no claim behind, so a corrected retry can proceed', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  await rejects(
    call('transactions:create', { ...income({ account: 'Ghost' }), idempotencyKey: 'idem-retry-1' }, { fetch: db.fetch }),
    'validation_failed',
  );
  const retry = await call('transactions:create', { ...income({ account: 'Cash' }), idempotencyKey: 'idem-retry-1' }, { fetch: db.fetch });
  assert.equal(retry.replayed, false);
  assert.equal(db.balance('Cash'), 12_500);
  assert.equal(db.count('transaction'), 1);
});

/* ─────────────────────────── pending payments ─────────────────────────── */

test('settling a pending payment links one income transaction and moves the balance atomically', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('pending:create', { client: 'Acme', amountCents: 5_000, addedAt: '2026-08-01', account: 'Cash' }, { fetch: db.fetch })) as { entity: { id: string } };
  const settled = (await call('pending:mark-paid', { id: created.entity.id, expectedSyncVersion: 1, paidOn: '2026-09-27' }, { fetch: db.fetch })) as {
    entity: { entity: { status: string; linkedTransactionId: string; syncVersion: number }; transaction: { id: string; amount: number } };
  };
  assert.equal(settled.entity.entity.status, 'paid');
  assert.equal(settled.entity.transaction.amount, 50);
  assert.equal(db.balance('Cash'), 15_000);
  assert.equal(db.count('transaction'), 1);

  // Replaying a settlement returns the same linked transaction, not a second one.
  const again = (await call('pending:mark-paid', { id: created.entity.id, expectedSyncVersion: 2 }, { fetch: db.fetch })) as { entity: { transaction: { id: string } } };
  assert.equal(again.entity.transaction.id, settled.entity.transaction.id);
  assert.equal(db.count('transaction'), 1);
  assert.equal(db.balance('Cash'), 15_000);
});

test('a pending payment can be updated and cancelled, and a settled one cannot be cancelled', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('pending:create', { client: 'Acme', amountCents: 5_000, addedAt: '2026-08-01' }, { fetch: db.fetch })) as { entity: { id: string } };
  const updated = (await call('pending:update', { id: created.entity.id, expectedSyncVersion: 1, amountCents: 6_000, note: 'partial' }, { fetch: db.fetch })) as { entity: { amountCents: number } };
  assert.equal(updated.entity.amountCents, 6_000);
  const cancelled = (await call('pending:cancel', { id: created.entity.id, expectedSyncVersion: 2, reason: 'client went away' }, { fetch: db.fetch })) as { entity: { status: string } };
  assert.equal(cancelled.entity.status, 'cancelled');
  await rejects(call('pending:update', { id: created.entity.id, expectedSyncVersion: 3, note: 'x' }, { fetch: db.fetch }), 'validation_failed', /open/i);

  const settled = (await call('pending:create', { client: 'Beta', amountCents: 1_000, addedAt: '2026-08-02' }, { fetch: db.fetch })) as { entity: { id: string } };
  await call('pending:mark-paid', { id: settled.entity.id, expectedSyncVersion: 1 }, { fetch: db.fetch });
  await rejects(call('pending:cancel', { id: settled.entity.id, expectedSyncVersion: 2 }, { fetch: db.fetch }), 'validation_failed', /cannot be cancelled/i);
});

/* ─────────────────────────── debts ─────────────────────────── */

test('a debt payment reduces the remaining amount and can close the debt', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('debts:create', { creditor: 'Bank of Albania', type: 'personal', originalAmountCents: 100_000, interestRate: 5 }, { fetch: db.fetch })) as { entity: { id: string } };
  const partial = (await call('debts:payment', { id: created.entity.id, expectedSyncVersion: 1, amountCents: 40_000 }, { fetch: db.fetch })) as {
    entity: { entity: { remainingAmountCents: number; percentagePaid: number; status: string }; transaction: unknown };
  };
  assert.equal(partial.entity.entity.remainingAmountCents, 60_000);
  assert.equal(partial.entity.entity.percentagePaid, 40);
  assert.equal(partial.entity.entity.status, 'active');
  assert.equal(partial.entity.transaction, null, 'the contract defaults to not creating a transaction');
  assert.equal(db.balance('Cash'), 10_000);

  await rejects(call('debts:payment', { id: created.entity.id, expectedSyncVersion: 2, amountCents: 90_000 }, { fetch: db.fetch }), 'validation_failed', /exceeds/i);
  await rejects(call('debts:close', { id: created.entity.id, expectedSyncVersion: 2 }, { fetch: db.fetch }), 'validation_failed', /final payment/i);

  const withTransaction = (await call('debts:payment', { id: created.entity.id, expectedSyncVersion: 2, amountCents: 60_000, createTransaction: true, account: 'Cash' }, { fetch: db.fetch })) as {
    entity: { entity: { status: string; percentagePaid: number; payments: { amountCents: number }[] }; transaction: { amount: number } };
  };
  assert.equal(withTransaction.entity.entity.status, 'closed');
  assert.equal(withTransaction.entity.entity.percentagePaid, 100);
  assert.equal(withTransaction.entity.transaction.amount, 600);
  // Only the payment that asked for a transaction moved the balance: the first
  // payment used the documented default of not creating one.
  assert.equal(db.balance('Cash'), -50_000);
  const closed = (await call('debts:close', { id: created.entity.id, expectedSyncVersion: 3 }, { fetch: db.fetch })) as { entity: { status: string } };
  assert.equal(closed.entity.status, 'closed');
});

/* ─────────────────────────── invoices ─────────────────────────── */

const invoiceWrite = (db: FakeDatabase, body: Record<string, unknown>) => call('invoices:create', body, { fetch: db.fetch });

test('creating an invoice reserves a number, creates the client and stores the totals', async () => {
  const db = createFakePostgrest([
    { kind: 'settings', id: 'singleton', data: { invoicePrefix: 'INV', invoiceNextNumber: 7, defaultInvoiceDueDays: 14, businessName: 'Studio' } } as never,
  ]);
  const created = (await invoiceWrite(db, {
    clientName: 'Acme', currency: 'EUR', issueDate: '2026-09-27',
    lineItems: [{ description: 'Milestone 1', quantityMilli: 2_000, unitPriceCents: 25_000, taxRateBasisPoints: 0 }],
  })) as { entity: { invoiceNumber: string; totalCents: number; remainingCents: number; clientId: string; dueDate: string; syncVersion: number } };
  assert.equal(created.entity.invoiceNumber, 'INV-0007');
  assert.equal(created.entity.totalCents, 50_000);
  assert.equal(created.entity.remainingCents, 50_000);
  assert.equal(created.entity.syncVersion, 1);
  assert.equal(created.entity.dueDate, '2026-10-11', 'due date is the issue date plus the default 14 days');
  assert.equal(db.count('client'), 1, 'a one-off client still gets a stable id');
  assert.equal((db.data('settings', 'singleton')?.invoiceNextNumber as number), 8);

  const second = (await invoiceWrite(db, { clientName: 'Beta', lineItems: [{ description: 'Work', quantityMilli: 1_000, unitPriceCents: 10_000 }] })) as { entity: { invoiceNumber: string } };
  assert.equal(second.entity.invoiceNumber, 'INV-0008');
});

test('two concurrent invoice creates can never share a number', async () => {
  const db = createFakePostgrest([
    { kind: 'settings', id: 'singleton', data: { invoicePrefix: 'INV', invoiceNextNumber: 1, defaultInvoiceDueDays: 14 } } as never,
  ]);
  const [a, b] = await Promise.all([
    invoiceWrite(db, { clientName: 'A', lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 100 }] }),
    invoiceWrite(db, { clientName: 'B', lineItems: [{ description: 'y', quantityMilli: 1_000, unitPriceCents: 100 }] }),
  ]);
  const numbers = [(a as { entity: { invoiceNumber: string } }).entity.invoiceNumber, (b as { entity: { invoiceNumber: string } }).entity.invoiceNumber];
  assert.equal(new Set(numbers).size, 2, `numbers must be unique, got ${numbers.join(',')}`);
});

test('an invoice with no line items is refused and burns no number', async () => {
  const db = createFakePostgrest([
    { kind: 'settings', id: 'singleton', data: { invoicePrefix: 'INV', invoiceNextNumber: 5, defaultInvoiceDueDays: 14 } } as never,
  ]);
  await rejects(invoiceWrite(db, { clientName: 'Acme', lineItems: [] }), 'validation_failed', /line item/i);
  await rejects(invoiceWrite(db, { clientName: 'Acme', lineItems: [{ description: 'x', quantityMilli: 0, unitPriceCents: 100 }] }), 'validation_failed', /quantity/i);
  await rejects(invoiceWrite(db, { clientName: 'Acme', lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 0 }] }), 'validation_failed', /price/i);
  assert.equal(db.data('settings', 'singleton')?.invoiceNextNumber, 5);
  assert.equal(db.count('invoice'), 0);
});

test('a partial payment records no income, and only final settlement books revenue once', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 0) as never]);
  const created = (await invoiceWrite(db, {
    clientName: 'Acme', issueDate: '2026-09-01', status: 'sent',
    lineItems: [{ description: 'Milestone', quantityMilli: 1_000, unitPriceCents: 100_000 }],
  })) as { entity: { id: string; totalCents: number } };
  const id = created.entity.id;

  const partial = (await call('invoices:payment', { id, expectedSyncVersion: 1, amountCents: 40_000, account: 'Cash' }, { fetch: db.fetch })) as {
    entity: { entity: { status: string; amountPaidCents: number; remainingCents: number }; transaction: unknown };
  };
  assert.equal(partial.entity.entity.status, 'partially_paid');
  assert.equal(partial.entity.entity.amountPaidCents, 40_000);
  assert.equal(partial.entity.transaction, null, 'a partial payment must not book income');
  assert.equal(db.count('transaction'), 0);
  assert.equal(db.balance('Cash'), 0);

  const settled = (await call('invoices:payment', { id, expectedSyncVersion: 2, amountCents: 60_000, account: 'Cash' }, { fetch: db.fetch })) as {
    entity: { entity: { status: string }; transaction: { amount: number } };
  };
  assert.equal(settled.entity.entity.status, 'paid');
  assert.equal(settled.entity.transaction.amount, 1_000, 'the linked transaction is the total, not the part');
  assert.equal(db.balance('Cash'), 100_000);
  assert.equal(db.count('transaction'), 1);

  // A later zero-balance re-settlement must not create a second income transaction.
  await rejects(call('invoices:payment', { id, expectedSyncVersion: 3, amountCents: 1_000, account: 'Cash' }, { fetch: db.fetch }), 'validation_failed', /exceeds/i);
  assert.equal(db.count('transaction'), 1);
  assert.equal(db.balance('Cash'), 100_000);
});

test('a draft invoice cannot receive a payment and a paid one cannot be cancelled or re-statused', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 0) as never]);
  const draft = (await invoiceWrite(db, { clientName: 'Acme', lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 5_000 }] })) as { entity: { id: string } };
  await rejects(call('invoices:payment', { id: draft.entity.id, expectedSyncVersion: 1, amountCents: 5_000 }, { fetch: db.fetch }), 'validation_failed', /send the invoice/i);
  await rejects(call('invoices:update', { id: draft.entity.id, expectedSyncVersion: 1, status: 'cancelled' }, { fetch: db.fetch }), 'validation_failed', /decided by its payments/i);
  const sent = (await call('invoices:update', { id: draft.entity.id, expectedSyncVersion: 1, status: 'sent' }, { fetch: db.fetch })) as { entity: { status: string; syncVersion: number } };
  assert.equal(sent.entity.status, 'sent');
  await rejects(call('invoices:update', { id: draft.entity.id, expectedSyncVersion: 2, status: 'sent' }, { fetch: db.fetch }), 'validation_failed', /only a draft/i);

  await call('invoices:payment', { id: draft.entity.id, expectedSyncVersion: 2, amountCents: 5_000, account: 'Cash' }, { fetch: db.fetch });
  await rejects(call('invoices:cancel', { id: draft.entity.id, expectedSyncVersion: 3 }, { fetch: db.fetch }), 'validation_failed', /cannot be cancelled/i);
  await rejects(call('invoices:update', { id: draft.entity.id, expectedSyncVersion: 3, notes: 'x' }, { fetch: db.fetch }), 'validation_failed', /paid invoice cannot be edited/);
});

test('an invoice edit cannot lower the total below what was already paid', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 0) as never]);
  const created = (await invoiceWrite(db, {
    clientName: 'Acme', issueDate: '2026-09-01', status: 'sent',
    lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 50_000 }],
  })) as { entity: { id: string } };
  await call('invoices:payment', { id: created.entity.id, expectedSyncVersion: 1, amountCents: 20_000, account: 'Cash' }, { fetch: db.fetch });
  await rejects(
    call('invoices:update', { id: created.entity.id, expectedSyncVersion: 2, lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 1_000 }] }, { fetch: db.fetch }),
    'validation_failed',
    /below the amount already paid/i,
  );
  await rejects(
    call('invoices:cancel', { id: created.entity.id, expectedSyncVersion: 2, reason: 'client dispute' }, { fetch: db.fetch }),
    'validation_failed',
    /cannot be cancelled/i,
  );
  const unpaid = (await invoiceWrite(db, {
    clientName: 'Beta', issueDate: '2026-09-01', status: 'sent',
    lineItems: [{ description: 'y', quantityMilli: 1_000, unitPriceCents: 10_000 }],
  })) as { entity: { id: string; syncVersion: number } };
  const cancelled = (await call('invoices:cancel', { id: unpaid.entity.id, expectedSyncVersion: 1, reason: 'client dispute' }, { fetch: db.fetch })).entity as { status: string };
  assert.equal(cancelled.status, 'cancelled');
});

test('duplicating an invoice allocates a new number and resets the money', async () => {
  const db = createFakePostgrest([
    { kind: 'settings', id: 'singleton', data: { invoicePrefix: 'INV', invoiceNextNumber: 20, defaultInvoiceDueDays: 14 } } as never,
    accountFixture('Cash', 0) as never,
  ]);
  const original = (await invoiceWrite(db, {
    clientName: 'Acme', issueDate: '2026-09-01', status: 'sent',
    lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 10_000 }],
  })) as { entity: { id: string } };
  await call('invoices:payment', { id: original.entity.id, expectedSyncVersion: 1, amountCents: 10_000 }, { fetch: db.fetch });
  const copy = (await call('invoices:duplicate', { id: original.entity.id, expectedSyncVersion: 2 }, { fetch: db.fetch })) as {
    entity: { id: string; invoiceNumber: string; status: string; amountPaidCents: number; remainingCents: number; totalCents: number; lineItems: { id: string }[] };
  };
  assert.equal(copy.entity.invoiceNumber, 'INV-0021', 'the original took 0020, so the copy takes the next one');
  assert.equal(copy.entity.status, 'draft');
  assert.equal(copy.entity.amountPaidCents, 0);
  assert.equal(copy.entity.remainingCents, copy.entity.totalCents);
  assert.notEqual(copy.entity.lineItems[0].id, undefined);
  assert.equal(db.count('invoice'), 2);
});

/* ─────────────────────────── clients, recurring, singletons ─────────────────────────── */

test('clients are created and updated, and an unknown id is a not_found', async () => {
  const db = createFakePostgrest();
  const created = (await call('clients:create', { name: 'Acme', company: 'Acme BV', email: 'hi@acme.test' }, { fetch: db.fetch })) as { entity: { id: string; name: string; syncVersion: number } };
  const updated = (await call('clients:update', { id: created.entity.id, expectedSyncVersion: 1, company: 'Acme Ltd' }, { fetch: db.fetch })) as { entity: { company: string; syncVersion: number } };
  assert.equal(updated.entity.company, 'Acme Ltd');
  assert.equal(updated.entity.syncVersion, 2);
  await rejects(call('clients:update', { id: 'client_missing', expectedSyncVersion: 1, name: 'x' }, { fetch: db.fetch }), 'not_found');
  await rejects(call('clients:create', { name: '   ' }, { fetch: db.fetch }), 'validation_failed', /client name/i);
});

test('recurring rules validate the frequency and version their edits', async () => {
  const db = createFakePostgrest();
  const created = (await call('recurring:create', { name: 'Rent', amountCents: 80_000, account: 'Bank', frequency: 'monthly', nextDueDate: '2026-10-01' }, { fetch: db.fetch })) as { entity: { id: string; syncVersion: number; active: boolean } };
  assert.equal(created.entity.active, true);
  await rejects(call('recurring:create', { name: 'Bad', amountCents: 100, account: 'Bank', frequency: 'daily', nextDueDate: '2026-10-01' }, { fetch: db.fetch }), 'validation_failed', /frequency/i);
  await rejects(call('recurring:create', { name: 'Bad', amountCents: 100, account: 'Bank', frequency: 'monthly', nextDueDate: 'tomorrow' }, { fetch: db.fetch }), 'validation_failed', /due date/i);
  const updated = (await call('recurring:update', { id: created.entity.id, expectedSyncVersion: 1, active: false, amountCents: 85_000 }, { fetch: db.fetch })) as { entity: { active: boolean; amountCents: number; syncVersion: number } };
  assert.equal(updated.entity.active, false);
  assert.equal(updated.entity.amountCents, 85_000);
});

test('budget updates only accept existing categories and keep the reserve clamped', async () => {
  const db = createFakePostgrest([
    { kind: 'budget', id: 'singleton', sync_version: 2, data: { month: '2026-09', protectedReserveCents: 1_000, categories: [{ name: 'Groceries', limitCents: 30_000, spentCents: 0 }], syncVersion: 2 } } as never,
  ]);
  await rejects(call('budget:update', { expectedSyncVersion: 2, categoryLimits: { Travel: 10_000 } }, { fetch: db.fetch }), 'validation_failed', /category not found/i);
  const updated = (await call('budget:update', { expectedSyncVersion: 2, categoryLimits: { Groceries: 40_000.4 }, protectedReserveCents: 2_000 }, { fetch: db.fetch })) as {
    entity: { categories: { limitCents: number }[]; protectedReserveCents: number; syncVersion: number };
  };
  assert.equal(updated.entity.categories[0].limitCents, 40_000, 'money is stored as integer cents');
  assert.equal(updated.entity.protectedReserveCents, 2_000);
  assert.equal(updated.entity.syncVersion, 3);
});

test('car goal and settings carry a version and reject unknown settings keys', async () => {
  const db = createFakePostgrest([
    { kind: 'car-goal', id: 'singleton', sync_version: 1, data: { currentCents: 100_000, targetCents: 500_000, minimumMonthlyCents: 50_000, syncVersion: 1 } } as never,
  ]);
  const goal = (await call('car-goal:update', { expectedSyncVersion: 1, targetCents: 600_000 }, { fetch: db.fetch })) as { entity: { targetCents: number; syncVersion: number } };
  assert.equal(goal.entity.targetCents, 600_000);
  assert.equal(goal.entity.syncVersion, 2);
  const readBack = (await read('car-goal', {}, db)) as { targetCents: number };
  assert.equal(readBack.targetCents, 600_000);

  await rejects(call('settings:update', { expectedSyncVersion: 1, notASetting: 'nope' } as Record<string, unknown>, { fetch: db.fetch }), 'validation_failed', /no settings/i);
  const settings = (await call('settings:update', { expectedSyncVersion: 1, businessName: 'Studio', notASetting: 'nope' } as Record<string, unknown>, { fetch: db.fetch })) as {
    entity: { businessName: string; syncVersion: number; notASetting?: string };
  };
  assert.equal(settings.entity.businessName, 'Studio');
  assert.equal(settings.entity.notASetting, undefined, 'an unknown key must never reach the stored document');
  assert.equal(settings.entity.syncVersion, 2);
});

test('workbook:setup is honest about Postgres having no workbook to create', async () => {
  const db = createFakePostgrest();
  const result = (await call('workbook:setup', {}, { fetch: db.fetch })) as { entity: { created: string[]; existing: readonly string[] } };
  assert.deepEqual(result.entity.created, []);
  assert.deepEqual([...result.entity.existing], ['finance_entities', 'finance_idempotency', 'finance_meta']);
  assert.equal(db.callsTo('/rpc/').length, 0, 'nothing is written');
});

/* ─────────────────────────── receipts ─────────────────────────── */

test('attaching a receipt resolves the metadata from Drive, never from the request', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const driveCalls: string[] = [];
  const driveFetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const body = JSON.parse(String(init.body ?? '{}')) as { action?: string; params?: Record<string, string> };
    driveCalls.push(String(body.action));
    assert.equal(body.params?.fileId, 'file_123');
    return new Response(JSON.stringify({ ok: true, data: { fileId: 'file_123', fileName: 'receipt.pdf', mimeType: 'application/pdf', size: 4_200, createdAt: '2026-09-27T10:00:00.000Z' } }), { status: 200 });
  }) as unknown as typeof fetch;

  const created = (await call('transactions:create', income(), { fetch: db.fetch })) as { entity: { id: string } };
  // One fetch, two upstreams: Drive for the receipt metadata, Postgres for the row.
  const split = ((input: RequestInfo | URL, init: RequestInit = {}) =>
    String(input).includes('script.example.com') ? driveFetch(input, init) : db.fetch(input, init)) as unknown as typeof fetch;
  const attached = (await callSupabaseWrite(
    { action: 'transactions:attach', actor: 'owner', source: 'web', requestId: 'req_1', body: { id: created.entity.id, expectedSyncVersion: 1, fileId: 'file_123', fileName: 'evil.exe', mimeType: 'application/x-msdownload', size: 10 } },
    config({ appsScriptUrl: 'https://script.example.com/exec', appsScriptToken: 'token' }),
    split,
  )) as { entity: { attachment: { fileName: string; mimeType: string; size: number }; syncVersion: number } };

  assert.deepEqual(driveCalls, ['getDriveFileMetadata']);
  assert.equal(attached.entity.attachment.fileName, 'receipt.pdf');
  assert.equal(attached.entity.attachment.mimeType, 'application/pdf');
  assert.equal(attached.entity.attachment.size, 4_200);
  assert.equal(attached.entity.syncVersion, 2);
  assert.equal((db.data('transaction', created.entity.id)?.attachment as { fileName: string }).fileName, 'receipt.pdf');
  assert.equal(db.rows('audit').some((row) => row.data.action === 'attach_receipt'), true);
});

test('attaching a receipt without Drive credentials is a config_missing error', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('transactions:create', income(), { fetch: db.fetch })) as { entity: { id: string } };
  await rejects(
    call('transactions:attach', { id: created.entity.id, expectedSyncVersion: 1, fileId: 'file_123' }, { fetch: db.fetch }),
    'config_missing',
  );
});

test('a forged attachment on create is rejected by the same type rules as Drive', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  await rejects(
    call('transactions:create', income({ attachment: { fileId: 'x', fileName: 'evil.exe', mimeType: 'application/x-msdownload', size: 10, createdAt: 'now' } }), { fetch: db.fetch }),
    'unsupported_file_type',
  );
  await rejects(
    call('transactions:create', income({ attachment: { fileId: 'x', fileName: 'receipt.pdf', mimeType: 'application/pdf', size: 40 * 1024 * 1024, createdAt: 'now' } }), { fetch: db.fetch }),
    'upload_too_large',
  );
  assert.equal(db.count('transaction'), 0);
});

/* ─────────────────────────── audit ─────────────────────────── */

test('every mutation writes an audit entry with the action, versions and idempotency key', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const created = (await call('transactions:create', { ...income(), idempotencyKey: 'audit-key-0001' }, { fetch: db.fetch })) as { entity: { id: string } };
  const audit = db.rows('audit');
  assert.equal(audit.length, 1);
  assert.equal(audit[0].data.entityType, 'transaction');
  assert.equal(audit[0].data.entityId, created.entity.id);
  assert.equal(audit[0].data.action, 'create');
  assert.equal(audit[0].data.actor, 'owner');
  assert.equal(audit[0].data.source, 'web');
  assert.equal(audit[0].data.requestId, 'req_test');
  assert.equal(audit[0].data.idempotencyKey, 'audit-key-0001');
  assert.equal(audit[0].data.newSyncVersion, 1);
  assert.equal(audit[0].entity_type, 'transaction');
  assert.equal(audit[0].entity_id, created.entity.id);

  await call('transactions:void', { id: created.entity.id, expectedSyncVersion: 1 }, { fetch: db.fetch });
  const voidAudit = db.rows('audit').find((row) => row.data.action === 'void');
  assert.equal(voidAudit?.data.previousSyncVersion, 1);
  assert.equal(voidAudit?.data.newSyncVersion, 2);
  assert.equal(voidAudit?.data.idempotencyKey, undefined, 'an unkeyed request records no key');
});

test('a linked write and its audit entry commit with the parent record', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 0) as never]);
  const created = (await invoiceWrite(db, {
    clientName: 'Acme', issueDate: '2026-09-01', status: 'sent', account: 'Cash',
    lineItems: [{ description: 'x', quantityMilli: 1_000, unitPriceCents: 10_000 }],
  })) as { entity: { id: string } };
  await call('invoices:payment', { id: created.entity.id, expectedSyncVersion: 1, amountCents: 10_000, account: 'Cash' }, { fetch: db.fetch });
  const actions = db.rows('audit').map((row) => `${row.data.entityType}:${row.data.action}`).sort();
  assert.deepEqual(actions, ['invoice:create', 'invoice:payment', 'transaction:create']);
  const linked = db.rows('audit').find((row) => row.data.entityType === 'transaction');
  assert.equal(linked?.data.summary, `linked to invoice ${created.entity.id}`);
});

/* ─────────────────────────── legacy rows ─────────────────────────── */

test('imported Sheet history stays read-only', async () => {
  const legacy = transactionFixture('legacy_1', { date: '2019-05-01', amount: 5, type: 'expense' });
  const db = createFakePostgrest([
    { ...legacy, legacy: true, data: { ...legacy.data, legacy: true } } as never,
  ]);
  await rejects(call('transactions:update', { id: 'legacy_1', expectedSyncVersion: 1, description: 'x' }, { fetch: db.fetch }), 'not_found');
  await rejects(call('transactions:void', { id: 'legacy_1', expectedSyncVersion: 1 }, { fetch: db.fetch }), 'not_found');
  const readOnly = (await read('transactions', {}, db)) as { items: { id: string; legacy: boolean }[] };
  assert.equal(readOnly.items[0].legacy, true);
});

/* ─────────────────────────── error semantics ─────────────────────────── */

test('every Supabase failure uses the shared error vocabulary with its canonical status', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const cases: { name: string; run: () => Promise<unknown>; code: string }[] = [
    { name: 'unknown account', code: 'validation_failed', run: () => call('transactions:create', income({ account: 'Ghost' }), { fetch: db.fetch }) },
    { name: 'stale version', code: 'version_conflict', run: async () => {
      const created = (await call('transactions:create', income(), { fetch: db.fetch })) as { entity: { id: string } };
      return call('transactions:update', { id: created.entity.id, expectedSyncVersion: 99, description: 'x' }, { fetch: db.fetch });
    } },
    { name: 'reused key', code: 'duplicate_request', run: async () => {
      await call('transactions:create', { ...income(), idempotencyKey: 'semantics-key-01' }, { fetch: db.fetch });
      return call('transactions:create', { ...income({ amountCents: 9_999 }), idempotencyKey: 'semantics-key-01' }, { fetch: db.fetch });
    } },
    { name: 'missing record', code: 'not_found', run: () => call('clients:update', { id: 'nope', expectedSyncVersion: 1, name: 'x' }, { fetch: db.fetch }) },
    { name: 'forged attachment', code: 'unsupported_file_type', run: () => call('transactions:create', income({ attachment: { fileId: 'x', fileName: 'a.exe', mimeType: 'application/octet-stream', size: 5, createdAt: 'now' } }), { fetch: db.fetch }) },
    { name: 'oversized attachment', code: 'upload_too_large', run: () => call('transactions:create', income({ attachment: { fileId: 'x', fileName: 'a.pdf', mimeType: 'application/pdf', size: 30 * 1024 * 1024, createdAt: 'now' } }), { fetch: db.fetch }) },
    { name: 'no drive credentials', code: 'config_missing', run: async () => {
      const created = (await call('transactions:create', income(), { fetch: db.fetch })) as { entity: { id: string } };
      return call('transactions:attach', { id: created.entity.id, expectedSyncVersion: 1, fileId: 'f' }, { fetch: db.fetch });
    } },
    { name: 'unreachable database', code: 'sheet_unavailable', run: () => call('transactions:create', income(), { fetch: (async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch }) },
    { name: 'database timeout', code: 'upstream_timeout', run: () => call('transactions:create', income(), { fetch: (async () => { const error = new Error('timed out'); error.name = 'TimeoutError'; throw error; }) as unknown as typeof fetch }) },
    { name: 'non-JSON response', code: 'invalid_response', run: () => call('transactions:create', income(), { fetch: (async () => new Response('<html>nope</html>', { status: 200 })) as unknown as typeof fetch }) },
  ];
  for (const scenario of cases) {
    await assert.rejects(scenario.run(), (error: unknown) => {
      const failure = error as { code?: string; status?: number; message?: string };
      assert.equal(failure.code, scenario.code, `${scenario.name}: code`);
      assert.equal(failure.status, ERROR_STATUS[scenario.code as keyof typeof ERROR_STATUS], `${scenario.name}: canonical status`);
      assert.ok(ErrorCodeSchema.safeParse(failure.code).success, `${scenario.name}: code is in the shared vocabulary`);
      assert.doesNotMatch(String(failure.message ?? ''), /service_role|eyJ|postgres(ql)?:\/\//i, `${scenario.name}: no secrets in the message`);
      return true;
    });
  }
});
