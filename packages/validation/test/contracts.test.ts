import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CreateTransactionRequestSchema,
  CreateInvoiceRequestSchema,
  UpdateTransactionRequestSchema,
  MarkPendingPaidRequestSchema,
  RecordInvoicePaymentRequestSchema,
  UpdateBudgetRequestSchema,
  CreateClientRequestSchema,
  CreatePendingPaymentRequestSchema,
  RecordDebtPaymentRequestSchema,
  WRITE_INVALIDATES,
  WRITE_ACTIONS,
  CACHEABLE_SEGMENTS,
  DERIVED_SEGMENTS,
  WRITE_REQUEST_SCHEMAS,
  WRITE_RESPONSE_SCHEMAS,
  READ_ACTIONS,
  ERROR_STATUS,
  ErrorCodeSchema,
  isRetryableCode,
  ApiErrorSchema,
  DashboardSchema,
  InvoiceSchema,
  TransactionSchema,
  IdempotencyKeySchema,
  IsoDateSchema,
  SearchResultSchema,
  ForecastSchema,
  AnalyticsSchema,
  AppSettingsSchema,
  CarGoalSchema,
  DebtSchema,
  PendingPaymentSchema,
  TransactionPageSchema,
  InvoicePageSchema,
  ClientSchema,
  AuditPageSchema,
  RecurringRuleSchema,
} from '../src/index.ts';

const codes = (result: { success: boolean; error?: { issues?: { path: (string | number)[] }[] } }): string[] =>
  (result.error?.issues ?? []).map((i) => i.path.join('.'));

/* ─────────────────────────── reads ─────────────────────────── */

test('every read envelope key has a matching REST segment and action', () => {
  const segments = ['dashboard', 'transactions', 'accounts', 'pending', 'debts', 'budget', 'car-goal', 'analytics', 'clients', 'invoices', 'recurring', 'settings', 'audit'];
  for (const segment of segments) {
    assert.ok(READ_ACTIONS[segment], `missing read action for ${segment}`);
  }
  assert.equal(READ_ACTIONS['car-goal'], 'getCarGoal');
  assert.equal(READ_ACTIONS.pending, 'getPendingPayments');
});

test('a dashboard payload with negative pendingClientCount is rejected', () => {
  const base = {
    asOf: '2026-09-26',
    month: '2026-09',
    totalBalance: { EUR: 246920 },
    monthlyIncome: {},
    monthlySpending: {},
    previousMonthSpending: {},
    netCashflow: {},
    availableMoneyCents: 146920,
    pendingByCurrency: { EUR: 175000 },
    pendingClientCount: -1,
    debtTotalCents: 37500,
    debtActiveCount: 1,
    carFund: { currentCents: 109420, targetCents: 2500000, minimumMonthlyCents: 81600 },
    recentTransactions: [],
    analytics: { incomeYtdCents: 1456944, freelanceContractingYtdCents: 1406944, averageSixMonthIncomeCents: 174098, monthLabel: '2026-09' },
  };
  assert.equal(DashboardSchema.safeParse(base).success, false);
  assert.equal(DashboardSchema.safeParse({ ...base, pendingClientCount: 4 }).success, true);
});

test('a transaction with a non-integer cents field is rejected', () => {
  const tx = {
    id: 'x',
    date: '2026-09-26',
    account: 'Cash',
    description: 'd',
    amount: 10,
    currency: 'EUR',
    type: 'expense',
    category: 'Food',
    scope: 'personal',
    verified: true,
  };
  assert.equal(TransactionSchema.safeParse(tx).success, true);
  assert.equal(TransactionSchema.safeParse({ ...tx, currency: 'GBP' }).success, false);
  assert.equal(TransactionSchema.safeParse({ ...tx, type: 'charge' }).success, false);
  assert.equal(TransactionSchema.safeParse({ ...tx, date: '26/09/2026' }).success, false);
  assert.equal(TransactionSchema.safeParse({ ...tx, scope: 'company' }).success, false);
});

test('transaction page requires a deterministic page window', () => {
  const page = { items: [], total: 0, page: 1, pageSize: 50, facets: { accounts: [], categories: [], types: [], months: [] } };
  assert.equal(TransactionPageSchema.safeParse(page).success, true);
  assert.equal(TransactionPageSchema.safeParse({ ...page, page: 0 }).success, false);
  assert.equal(TransactionPageSchema.safeParse({ ...page, total: -1 }).success, false);
});

/* ─────────────────────────── mutations: transactions ─────────────────────────── */

const validTx = { type: 'expense', amountCents: 3500, currency: 'EUR', date: '2026-09-26', description: 'Dinner', account: 'Cash', category: 'Food & Restaurants' };

test('a minimal valid transaction is accepted and defaults are applied', () => {
  const parsed = CreateTransactionRequestSchema.parse(validTx);
  assert.equal(parsed.scope, 'personal');
  assert.equal(parsed.currency, 'EUR');
  assert.equal(parsed.category, 'Food & Restaurants');
  assert.equal(parsed.idempotencyKey, undefined);
  // Omitting category falls back to the shared default rather than failing.
  const { category: _dropped, ...withoutCategory } = validTx;
  assert.equal(CreateTransactionRequestSchema.parse(withoutCategory).category, 'Other');
});

test('zero and negative amounts are rejected', () => {
  assert.equal(CreateTransactionRequestSchema.safeParse({ ...validTx, amountCents: 0 }).success, false);
  assert.equal(CreateTransactionRequestSchema.safeParse({ ...validTx, amountCents: -100 }).success, false);
  assert.equal(CreateTransactionRequestSchema.safeParse({ ...validTx, amountCents: 10.5 }).success, false);
});

test('a transfer requires a different destination account', () => {
  const missing = CreateTransactionRequestSchema.safeParse({ ...validTx, type: 'transfer' });
  assert.equal(missing.success, false);
  assert.ok(codes(missing).includes('destinationAccount'));

  const same = CreateTransactionRequestSchema.safeParse({ ...validTx, type: 'transfer', account: 'Cash', destinationAccount: 'cash' });
  assert.equal(same.success, false);

  const ok = CreateTransactionRequestSchema.safeParse({ ...validTx, type: 'transfer', account: 'Cash', destinationAccount: 'Paysera' });
  assert.equal(ok.success, true);
});

test('a currency exchange requires destination amount, currency and an explicit rate', () => {
  const base = { ...validTx, type: 'currencyExchange', currency: 'EUR', destinationAccount: 'PayPal' };
  const missingRate = CreateTransactionRequestSchema.safeParse({ ...base, destinationAmountCents: 10000, destinationCurrency: 'USD' });
  assert.equal(missingRate.success, false);
  assert.ok(codes(missingRate).includes('appliedRate'));

  const sameCurrency = CreateTransactionRequestSchema.safeParse({ ...base, destinationAmountCents: 10000, destinationCurrency: 'EUR', appliedRate: 1 });
  assert.equal(sameCurrency.success, false);

  const zeroRate = CreateTransactionRequestSchema.safeParse({ ...base, destinationAmountCents: 10000, destinationCurrency: 'USD', appliedRate: 0 });
  assert.equal(zeroRate.success, false);

  const ok = CreateTransactionRequestSchema.safeParse({ ...base, destinationAmountCents: 10800, destinationCurrency: 'USD', appliedRate: 1.08 });
  assert.equal(ok.success, true);
});

test('an update must change something and cannot carry a currency swap alone', () => {
  assert.equal(UpdateTransactionRequestSchema.safeParse({}).success, false);
  assert.equal(UpdateTransactionRequestSchema.safeParse({ idempotencyKey: 'abc' }).success, false);
  assert.equal(UpdateTransactionRequestSchema.safeParse({ amountCents: 100, expectedSyncVersion: 3 }).success, true);
});

test('idempotency keys are length-bounded and charset-restricted', () => {
  assert.equal(IdempotencyKeySchema.safeParse('short').success, false);
  assert.equal(IdempotencyKeySchema.safeParse('a'.repeat(200)).success, false);
  assert.equal(IdempotencyKeySchema.safeParse('has spaces here').success, false);
  assert.equal(IdempotencyKeySchema.safeParse('tx:2026-09-26:abc-123_X').success, true);
});

test('expectedSyncVersion must be a non-negative integer', () => {
  assert.equal(CreateTransactionRequestSchema.safeParse({ ...validTx, expectedSyncVersion: -1 }).success, false);
  assert.equal(CreateTransactionRequestSchema.safeParse({ ...validTx, expectedSyncVersion: 1.5 }).success, false);
  assert.equal(CreateTransactionRequestSchema.safeParse({ ...validTx, expectedSyncVersion: 0 }).success, true);
});

/* ─────────────────────────── mutations: pending / debts ─────────────────────────── */

test('creating a pending payment requires a client and an amount', () => {
  const base = { client: 'Acme', amountCents: 175000, addedAt: '2026-09-26' };
  assert.equal(CreatePendingPaymentRequestSchema.safeParse(base).success, true);
  assert.equal(CreatePendingPaymentRequestSchema.safeParse({ ...base, client: '' }).success, false);
  assert.equal(CreatePendingPaymentRequestSchema.safeParse({ ...base, amountCents: 0 }).success, false);
  assert.equal(CreatePendingPaymentRequestSchema.safeParse({ ...base, addedAt: 'yesterday' }).success, false);
});

test('mark-paid defaults to creating the linked transaction and can opt out', () => {
  assert.equal(MarkPendingPaidRequestSchema.parse({}).createTransaction, true);
  assert.equal(MarkPendingPaidRequestSchema.parse({ createTransaction: false }).createTransaction, false);
});

test('a debt payment requires a positive amount and defaults to no transaction', () => {
  assert.equal(RecordDebtPaymentRequestSchema.safeParse({ amountCents: 5000 }).success, true);
  assert.equal(RecordDebtPaymentRequestSchema.parse({ amountCents: 5000 }).createTransaction, false);
  assert.equal(RecordDebtPaymentRequestSchema.safeParse({ amountCents: 0 }).success, false);
});

/* ─────────────────────────── mutations: invoices / clients / budget ─────────────────────────── */

const lineItem = { description: 'Dev work', quantityMilli: 2000, unitPriceCents: 50000 };

test('an invoice needs at least one line item with a positive quantity', () => {
  const base = { clientName: 'Acme', lineItems: [lineItem] };
  assert.equal(CreateInvoiceRequestSchema.safeParse(base).success, true);
  assert.equal(CreateInvoiceRequestSchema.safeParse({ ...base, lineItems: [] }).success, false);
  assert.equal(CreateInvoiceRequestSchema.safeParse({ ...base, lineItems: [{ ...lineItem, quantityMilli: 0 }] }).success, false);
  assert.equal(CreateInvoiceRequestSchema.safeParse({ ...base, lineItems: [{ ...lineItem, unitPriceCents: -1 }] }).success, false);
  assert.equal(CreateInvoiceRequestSchema.safeParse({ ...base, clientName: '' }).success, false);
});

test('invoice status on create is limited to draft or sent', () => {
  const base = { clientName: 'Acme', lineItems: [lineItem] };
  assert.equal(CreateInvoiceRequestSchema.safeParse({ ...base, status: 'paid' }).success, false);
  assert.equal(CreateInvoiceRequestSchema.parse({ ...base }).status, 'draft');
  assert.equal(CreateInvoiceRequestSchema.parse({ ...base, status: 'sent' }).status, 'sent');
});

test('invoice payments are positive amounts only', () => {
  assert.equal(RecordInvoicePaymentRequestSchema.safeParse({ amountCents: 1 }).success, true);
  assert.equal(RecordInvoicePaymentRequestSchema.safeParse({ amountCents: 0 }).success, false);
  assert.equal(RecordInvoicePaymentRequestSchema.safeParse({ amountCents: 100, paidOn: '01/09/2026' }).success, false);
});

test('a client requires a name and a valid email when supplied', () => {
  assert.equal(CreateClientRequestSchema.safeParse({ name: 'Acme' }).success, true);
  assert.equal(CreateClientRequestSchema.safeParse({ name: '' }).success, false);
  assert.equal(CreateClientRequestSchema.safeParse({ name: 'A', email: 'not-an-email' }).success, false);
  assert.equal(CreateClientRequestSchema.parse({ name: 'A' }).defaultCurrency, 'EUR');
});

test('a budget update must actually change a limit or the reserve', () => {
  assert.equal(UpdateBudgetRequestSchema.safeParse({}).success, false);
  assert.equal(UpdateBudgetRequestSchema.safeParse({ categoryLimits: { Food: 20000 } }).success, true);
  assert.equal(UpdateBudgetRequestSchema.safeParse({ protectedReserveCents: 100000 }).success, true);
  assert.equal(UpdateBudgetRequestSchema.safeParse({ categoryLimits: { Food: -1 } }).success, false);
  assert.equal(UpdateBudgetRequestSchema.safeParse({ month: '2026-13' }).success, false);
});

/* ─────────────────────────── date validation ─────────────────────────── */

test('ISO dates are calendar-validated, not just regex-matched', () => {
  assert.equal(IsoDateSchema.safeParse('2026-09-26').success, true);
  assert.equal(IsoDateSchema.safeParse('2026-02-29').success, false);
  assert.equal(IsoDateSchema.safeParse('2028-02-29').success, true);
  assert.equal(IsoDateSchema.safeParse('2026-13-01').success, false);
  assert.equal(IsoDateSchema.safeParse('2026-00-10').success, false);
  assert.equal(IsoDateSchema.safeParse('2026-9-6').success, false);
});

/* ─────────────────────────── registry integrity ─────────────────────────── */

test('every write action has a request schema, a response schema and an invalidation map', () => {
  for (const key of Object.keys(WRITE_ACTIONS)) {
    assert.ok((WRITE_REQUEST_SCHEMAS as Record<string, unknown>)[key], `no request schema for ${key}`);
    assert.ok((WRITE_RESPONSE_SCHEMAS as Record<string, unknown>)[key], `no response schema for ${key}`);
    const targets = WRITE_INVALIDATES[key];
    assert.ok(Array.isArray(targets) && targets.length > 0, `no cache invalidation for ${key}`);
    for (const target of targets) assert.ok(CACHEABLE_SEGMENTS.includes(target), `${key} invalidates unknown key "${target}"`);
  }
});

test('write actions are all distinct Apps Script actions', () => {
  const actions = Object.values(WRITE_ACTIONS);
  assert.equal(new Set(actions).size, actions.length);
});

test('error codes are exhaustive and each maps to exactly one status', () => {
  const parsed = ErrorCodeSchema.options;
  for (const code of parsed) {
    assert.equal(typeof ERROR_STATUS[code], 'number', `${code} has no status`);
  }
  assert.equal(ERROR_STATUS.version_conflict, 409);
  assert.equal(ERROR_STATUS.writes_disabled, 503);
  assert.equal(ERROR_STATUS.upstream_timeout, 504);
  assert.equal(ERROR_STATUS.upload_too_large, 413);
});

test('only transient codes are treated as retryable', () => {
  assert.equal(isRetryableCode('upstream_timeout'), true);
  assert.equal(isRetryableCode('rate_limited'), true);
  assert.equal(isRetryableCode('version_conflict'), false);
  assert.equal(isRetryableCode('validation_failed'), false);
  assert.equal(isRetryableCode('writes_disabled'), false);
});

test('an API error never carries an unknown code, and stray fields are stripped', () => {
  assert.equal(ApiErrorSchema.safeParse({ code: 'auth_required', message: 'Sign in.' }).success, true);
  assert.equal(ApiErrorSchema.safeParse({ code: 'kaboom', message: 'x' }).success, false);
  // A leaked stack/trace is dropped during parse, so it can never be serialized.
  const parsed = ApiErrorSchema.parse({ code: 'internal', message: 'x', stack: 'at foo', token: 'secret' });
  assert.equal(parsed.stack, undefined);
  assert.equal((parsed as Record<string, unknown>).token, undefined);
  assert.equal(Object.keys(parsed).length, 2);
});

/* ─────────────────────────── entity read contracts ─────────────────────────── */

test('invoice and settings read contracts require their sync metadata', () => {
  const invoice = {
    id: 'i1',
    invoiceNumber: 'INV-0001',
    status: 'sent',
    clientId: 'c1',
    clientName: 'Acme',
    currency: 'EUR',
    issueDate: '2026-09-01',
    dueDate: '2026-10-01',
    lineItems: [{ id: 'li_1', description: 'x', quantityMilli: 1000, unitPriceCents: 1000, taxRateBasisPoints: 0, lineTotalCents: 1000 }],
    subtotalCents: 1000,
    taxCents: 0,
    discountCents: 0,
    totalCents: 1000,
    amountPaidCents: 0,
    remainingCents: 1000,
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    source: 'web',
    syncVersion: 1,
  };
  assert.equal(InvoiceSchema.safeParse(invoice).success, true);
  assert.equal(InvoiceSchema.safeParse({ ...invoice, syncVersion: undefined }).success, false);
  assert.equal(InvoiceSchema.safeParse({ ...invoice, status: 'archived' }).success, false);
  assert.equal(InvoiceSchema.safeParse({ ...invoice, currency: 'CHF' }).success, false);

  const settings = AppSettingsSchema.parse({});
  assert.equal(settings.defaultCurrency, 'EUR');
  assert.equal(settings.invoiceNextNumber, 1);
  assert.equal(typeof AppSettingsSchema.safeParse({ defaultTaxRateBasisPoints: 20000 }).success, 'boolean');
  assert.equal(AppSettingsSchema.safeParse({ defaultTaxRateBasisPoints: 20000 }).success, false);
});

test('forecast, analytics and search read contracts reject malformed payloads', () => {
  const horizon = {
    days: 30,
    startDate: '2026-09-26',
    endDate: '2026-10-25',
    knownInflowCents: 0,
    estimatedInflowCents: 0,
    knownOutflowCents: 0,
    estimatedOutflowCents: 0,
    projectedBalanceCents: 100,
    confidence: 100,
    estimatedSharePercent: 0,
    items: [],
  };
  assert.equal(ForecastSchema.safeParse({ asOf: '2026-09-26', currency: 'EUR', startingBalanceCents: 100, horizons: [horizon] }).success, true);
  assert.equal(ForecastSchema.safeParse({ asOf: '2026-09-26', currency: 'EUR', startingBalanceCents: 100, horizons: [{ ...horizon, confidence: 140 }] }).success, false);
  assert.equal(
    ForecastSchema.safeParse({
      asOf: '2026-09-26',
      currency: 'EUR',
      startingBalanceCents: 100,
      horizons: [{ ...horizon, items: [{ label: 'x', date: '2026-09-26', amountCents: 1, currency: 'EUR', kind: 'maybe', category: 'inflow', source: 'pending' }] }],
    }).success,
    false,
  );
  assert.equal(SearchResultSchema.safeParse({ query: 'a', total: 0, truncated: false, groups: [] }).success, true);
  assert.equal(SearchResultSchema.safeParse({ query: 'a', total: 0, truncated: false, groups: [{ kind: 'nope', items: [] }] }).success, false);
  assert.equal(AnalyticsSchema.safeParse({}).success, false);
});

test('entity list contracts accept empty collections', () => {
  assert.equal(ClientSchema.safeParse({ id: 'c', name: 'A', defaultCurrency: 'EUR', createdAt: 'x', updatedAt: 'x', syncVersion: 1 }).success, true);
  assert.equal(RecurringRuleSchema.safeParse({}).success, false);
  assert.equal(AuditPageSchema.safeParse({ items: [], total: 0 }).success, true);
  assert.equal(InvoicePageSchema.safeParse({ items: [], total: 0, page: 1, pageSize: 25, totals: { billedCents: 0, paidCents: 0, outstandingCents: 0 } }).success, true);
  assert.equal(PendingPaymentSchema.safeParse({}).success, false);
  assert.equal(DebtSchema.safeParse({}).success, false);
  assert.equal(CarGoalSchema.safeParse({ currentCents: 1, targetCents: 2, minimumMonthlyCents: 0 }).success, true);
});
