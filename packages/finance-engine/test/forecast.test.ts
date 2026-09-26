import test from 'node:test';
import assert from 'node:assert/strict';
import { advanceRecurring, calculateForecast, calculateProjectedEndOfMonth, nextOccurrence, receivablesAging } from '../src/forecast.ts';
import type { Budget, Invoice, PendingPayment, RecurringRule, Transaction } from '../src/types.ts';

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'x',
  date: '2026-09-10',
  account: 'Paysera',
  description: 'row',
  amount: 0,
  currency: 'EUR',
  type: 'expense',
  category: 'General',
  scope: 'personal',
  verified: true,
  ...over,
});

const AS_OF = '2026-09-26';
const MONTH = '2026-09';

const rule = (over: Partial<RecurringRule> = {}): RecurringRule => ({
  id: 'r',
  name: 'Netflix',
  amountCents: 1299,
  currency: 'EUR',
  frequency: 'monthly',
  category: 'Subscriptions',
  account: 'Paysera',
  scope: 'personal',
  nextDueDate: '2026-10-05',
  active: true,
  autoCreate: false,
  syncVersion: 1,
  createdAt: AS_OF,
  updatedAt: AS_OF,
  ...over,
});

const openInvoice = (over: Partial<Invoice> = {}): Invoice => ({
  id: 'i',
  invoiceNumber: 'INV-0001',
  status: 'sent',
  clientId: 'c',
  clientName: 'Acme',
  currency: 'EUR',
  issueDate: '2026-09-01',
  dueDate: '2026-10-15',
  lineItems: [],
  subtotalCents: 10000,
  taxCents: 0,
  discountCents: 0,
  totalCents: 10000,
  amountPaidCents: 0,
  remainingCents: 10000,
  createdAt: AS_OF,
  updatedAt: AS_OF,
  source: 'web',
  syncVersion: 1,
  ...over,
});

test('nextOccurrence returns the due date when it is inside the window', () => {
  assert.equal(nextOccurrence(rule({ nextDueDate: '2026-10-05' }), AS_OF, '2026-10-26'), '2026-10-05');
});

test('nextOccurrence returns null when the due date is past the horizon', () => {
  assert.equal(nextOccurrence(rule({ nextDueDate: '2026-11-05' }), AS_OF, '2026-10-26'), null);
});

test('a stale nextDueDate still projects a known occurrence inside the window', () => {
  assert.equal(nextOccurrence(rule({ nextDueDate: '2025-01-05' }), AS_OF, '2026-10-26'), AS_OF);
});

test('advanceRecurring covers every supported frequency', () => {
  assert.equal(advanceRecurring('2026-01-05', 'weekly'), '2026-01-12');
  assert.equal(advanceRecurring('2026-01-31', 'monthly'), '2026-02-28');
  assert.equal(advanceRecurring('2026-01-05', 'quarterly'), '2026-04-05');
  assert.equal(advanceRecurring('2026-02-29', 'yearly'), '2027-02-28');
});

test('forecast classifies known vs estimated and never merges currencies', () => {
  const result = calculateForecast({
    asOf: AS_OF,
    startingBalanceCents: 1_000_000,
    currency: 'EUR',
    transactions: [
      tx({ date: '2026-09-10', type: 'income', amount: 300000 }),
      tx({ date: '2026-09-11', type: 'expense', amount: 100000 }),
    ],
    pending: [
      { id: 'p1', client: 'Acme', amountCents: 50000, currency: 'EUR', status: 'open', addedAt: '2026-09-01', daysWaiting: 2, priority: 'n', dueDate: '2026-10-01' },
      { id: 'p2', client: 'Other', amountCents: 99999, currency: 'USD', status: 'open', addedAt: '2026-09-01', daysWaiting: 2, priority: 'n', dueDate: '2026-10-01' },
    ],
    recurring: [rule()],
  });
  const d30 = result.find((h) => h.days === 30);
  assert.ok(d30);
  assert.equal(d30.knownInflowCents, 50000); // USD pending excluded
  assert.equal(d30.knownOutflowCents, 1299);
  assert.ok(d30.estimatedInflowCents > 0);
  assert.ok(d30.estimatedOutflowCents > 0);
  assert.ok(d30.confidence < 100);
  assert.ok(d30.estimatedSharePercent > 0);
  for (const item of d30.items) {
    assert.ok(item.kind === 'known' || item.kind === 'estimated');
    assert.equal(item.currency, 'EUR');
  }
});

test('a 7-day horizon is narrower than a 90-day horizon', () => {
  const result = calculateForecast({ asOf: AS_OF, startingBalanceCents: 0, currency: 'EUR', transactions: [tx({ date: '2026-09-10', type: 'expense', amount: 30000 })] }, [7, 30, 90]);
  const [d7, , d90] = result;
  assert.ok(d90.estimatedOutflowCents > d7.estimatedOutflowCents);
  assert.equal(d7.endDate, '2026-10-02');
  assert.equal(d90.endDate, '2026-12-24');
});

test('forecast is fully known (confidence 100) with no history to estimate from', () => {
  const result = calculateForecast({ asOf: AS_OF, startingBalanceCents: 0, currency: 'EUR', transactions: [] }, [30]);
  assert.equal(result[0].estimatedInflowCents, 0);
  assert.equal(result[0].estimatedOutflowCents, 0);
  assert.equal(result[0].confidence, 100);
  assert.equal(result[0].projectedBalanceCents, 0);
});

test('draft, paid and cancelled invoices never forecast as inflow', () => {
  const result = calculateForecast(
    {
      asOf: AS_OF,
      startingBalanceCents: 0,
      currency: 'EUR',
      transactions: [],
      invoices: [
        openInvoice({ id: 'a', status: 'draft' }),
        openInvoice({ id: 'b', status: 'paid', remainingCents: 0 }),
        openInvoice({ id: 'c', status: 'cancelled' }),
        openInvoice({ id: 'd', status: 'sent' }),
      ],
    },
    [30],
  );
  assert.equal(result[0].knownInflowCents, 10000);
});

test('inactive recurring rules are excluded', () => {
  const result = calculateForecast({ asOf: AS_OF, startingBalanceCents: 0, currency: 'EUR', transactions: [], recurring: [rule({ active: false })] }, [30]);
  assert.equal(result[0].knownOutflowCents, 0);
});

test('projected end of month scales the 30-day projection to the remaining days', () => {
  const horizon = {
    days: 30,
    startDate: AS_OF,
    endDate: '2026-10-25',
    knownInflowCents: 0,
    estimatedInflowCents: 300000,
    knownOutflowCents: 0,
    estimatedOutflowCents: 100000,
    projectedBalanceCents: 200000,
    confidence: 0,
    estimatedSharePercent: 100,
    items: [],
  };
  // 2026-09-26 → 2026-09-30 inclusive = 5 days of 30.
  assert.equal(calculateProjectedEndOfMonth(1_000_000, MONTH, AS_OF, horizon), 1_000_000 + 33_333);
});

test('projected end of month contributes nothing once the month has ended', () => {
  const horizon = {
    days: 30,
    startDate: AS_OF,
    endDate: '2026-10-25',
    knownInflowCents: 0,
    estimatedInflowCents: 300000,
    knownOutflowCents: 0,
    estimatedOutflowCents: 0,
    projectedBalanceCents: 300000,
    confidence: 0,
    estimatedSharePercent: 100,
    items: [],
  };
  // as-of is in October, so September contributes 0 days, not 1.
  assert.equal(calculateProjectedEndOfMonth(1_000_000, MONTH, '2026-10-05', horizon), 1_000_000);
  // as-of on the last day of the month contributes exactly that one day.
  assert.equal(calculateProjectedEndOfMonth(1_000_000, MONTH, '2026-09-30', horizon), 1_010_000);
});

test('receivables aging buckets by days past due', () => {
  const rows: PendingPayment[] = [
    { id: '1', client: 'A', amountCents: 100, currency: 'EUR', status: 'open', addedAt: AS_OF, daysWaiting: 1, priority: 'n', dueDate: '2026-10-30' },
    { id: '2', client: 'B', amountCents: 200, currency: 'EUR', status: 'open', addedAt: AS_OF, daysWaiting: 1, priority: 'n', dueDate: '2026-09-20' },
    { id: '3', client: 'C', amountCents: 400, currency: 'EUR', status: 'open', addedAt: AS_OF, daysWaiting: 1, priority: 'n', dueDate: '2026-08-01' },
    { id: '4', client: 'D', amountCents: 800, currency: 'EUR', status: 'open', addedAt: AS_OF, daysWaiting: 1, priority: 'n', dueDate: '2026-05-01' },
  ];
  const buckets = receivablesAging(rows, AS_OF, 'EUR');
  assert.equal(buckets.current, 100);
  assert.equal(buckets.d1to30, 200);
  assert.equal(buckets.d31to60, 400);
  assert.equal(buckets.d60plus, 800);
});

test('forecast item list is bounded', () => {
  const many = Array.from({ length: 400 }, (_, i) => ({
    id: `p${i}`,
    client: `C${i}`,
    amountCents: 100,
    currency: 'EUR' as const,
    status: 'open',
    addedAt: AS_OF,
    daysWaiting: 1,
    priority: 'n',
    dueDate: '2026-10-01',
  }));
  const result = calculateForecast({ asOf: AS_OF, startingBalanceCents: 0, currency: 'EUR', transactions: [], pending: many }, [30]);
  assert.equal(result[0].items.length, 200);
});

test('budget unspent remainder is treated as expected outflow', () => {
  const budget: Budget = {
    month: MONTH,
    protectedReserveCents: 0,
    categories: [{ name: 'Food', limitCents: 30000, spentCents: 10000 }],
  };
  const withBudget = calculateForecast({ asOf: AS_OF, startingBalanceCents: 0, currency: 'EUR', transactions: [], budget }, [30]);
  const withoutBudget = calculateForecast({ asOf: AS_OF, startingBalanceCents: 0, currency: 'EUR', transactions: [] }, [30]);
  assert.ok(withBudget[0].estimatedOutflowCents > withoutBudget[0].estimatedOutflowCents);
});
