import test from 'node:test';
import assert from 'node:assert/strict';
import {
  addDays,
  addMonths,
  breakdown,
  calculateAverageMonthlyIncome,
  calculateAverageMonthlySpending,
  calculateBudgetUtilization,
  calculateCarGoalProjection,
  calculateCashRunwayMonths,
  calculateReceivables,
  calculateRollingWindow,
  calculateYearToDate,
  daysBetween,
  expenseByCategory,
  incomeByClient,
  monthRange,
} from '../src/calculations.ts';
import type { Budget, Debt, PendingPayment, Transaction } from '../src/types.ts';

const tx = (over: Partial<Transaction> = {}): Transaction => ({
  id: 'x',
  date: '2026-09-10',
  account: 'Paysera',
  description: 'row',
  amount: 10,
  currency: 'EUR',
  type: 'expense',
  category: 'General',
  scope: 'personal',
  verified: true,
  ...over,
});

const pending = (over: Partial<PendingPayment> = {}): PendingPayment => ({
  id: 'p',
  client: 'c',
  amountCents: 0,
  currency: 'EUR',
  status: 'open',
  addedAt: '2026-09-01',
  daysWaiting: 10,
  priority: 'normal',
  ...over,
});

/* ─────────────────────────── date helpers ─────────────────────────── */

test('addDays crosses months, years and leap days without timezone drift', () => {
  assert.equal(addDays('2026-09-26', 5), '2026-10-01');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
  assert.equal(addDays('2028-02-28', 1), '2028-02-29'); // leap year
  assert.equal(addDays('2026-02-28', 1), '2026-03-01'); // non-leap year
});

test('addMonths clamps to the last valid day of the target month', () => {
  assert.equal(addMonths('2026-01-31', 1), '2026-02-28');
  assert.equal(addMonths('2028-01-31', 1), '2028-02-29');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addMonths('2026-03-31', -1), '2026-02-28');
  assert.equal(addMonths('2026-05-10', 12), '2027-05-10');
});

test('daysBetween is a signed whole-day count', () => {
  assert.equal(daysBetween('2026-09-01', '2026-09-30'), 29);
  assert.equal(daysBetween('2026-09-30', '2026-09-01'), -29);
  assert.equal(daysBetween('2026-09-10', '2026-09-10'), 0);
  assert.equal(daysBetween('2024-02-28', '2024-03-01'), 2); // leap year
});

test('monthRange is inclusive across a year boundary', () => {
  assert.deepEqual(monthRange('2026-11', '2027-02'), ['2026-11', '2026-12', '2027-01', '2027-02']);
  assert.deepEqual(monthRange('2026-09', '2026-09'), ['2026-09']);
});

/* ─────────────────────────── rolling / YTD ─────────────────────────── */

test('calculateRollingWindow is an inclusive day window and excludes transfers', () => {
  const rows = [
    tx({ date: '2026-09-20', type: 'income', amount: 100 }),
    tx({ date: '2026-09-26', type: 'expense', amount: 40 }),
    tx({ date: '2026-09-26', type: 'transfer', amount: 999 }),
    tx({ date: '2026-09-26', type: 'refund', amount: 5 }),
    tx({ date: '2026-09-26', type: 'expense', amount: 5, status: 'void' }),
  ];
  const window = calculateRollingWindow(rows, '2026-09-26', 7, 'EUR');
  assert.equal(window.incomeCents, 10000);
  assert.equal(window.spendingCents, 4000 - 500);
  assert.equal(window.netCents, 10000 - 3500);
});

test('a 1-day rolling window is exactly the as-of day', () => {
  const rows = [tx({ date: '2026-09-26', type: 'income', amount: 7 }), tx({ date: '2026-09-25', type: 'income', amount: 9 })];
  assert.equal(calculateRollingWindow(rows, '2026-09-26', 1, 'EUR').incomeCents, 700);
});

test('calculateYearToDate returns net and a savings rate clamped to 0-100', () => {
  const rows = [
    tx({ date: '2026-01-05', type: 'income', amount: 2000 }),
    tx({ date: '2026-06-05', type: 'expense', amount: 500 }),
    tx({ date: '2025-12-31', type: 'income', amount: 99999 }),
  ];
  const ytd = calculateYearToDate(rows, '2026', 'EUR');
  assert.equal(ytd.incomeCents, 200000);
  assert.equal(ytd.expenseCents, 50000);
  assert.equal(ytd.netCents, 150000);
  assert.equal(ytd.savingsRatePercent, 75);
});

test('savings rate is 0 (not NaN) with no income and clamps negatives to 0', () => {
  assert.equal(calculateYearToDate([], '2026', 'EUR').savingsRatePercent, 0);
  const overspent = [tx({ date: '2026-01-01', type: 'expense', amount: 100 })];
  assert.equal(calculateYearToDate(overspent, '2026', 'EUR').savingsRatePercent, 0);
});

test('calculateYearToDate never merges currencies', () => {
  const rows = [tx({ date: '2026-01-01', type: 'income', amount: 10 }), tx({ date: '2026-01-01', type: 'income', amount: 20, currency: 'USD' })];
  assert.equal(calculateYearToDate(rows, '2026', 'EUR').incomeCents, 1000);
  assert.equal(calculateYearToDate(rows, '2026', 'USD').incomeCents, 2000);
});

/* ─────────────────────────── averages ─────────────────────────── */

test('average monthly income counts silent months as zero', () => {
  const rows = [
    tx({ date: '2026-09-01', type: 'income', amount: 300 }),
    tx({ date: '2026-08-01', type: 'income', amount: 100 }),
    tx({ date: '2026-07-01', type: 'income', amount: 0 }),
  ];
  // 3 trailing months (Jul, Aug, Sep) = (0 + 10000 + 30000) / 3
  assert.equal(calculateAverageMonthlyIncome(rows, '2026-09', 3, 'EUR'), 13333);
  assert.equal(calculateAverageMonthlyIncome(rows, '2026-09', 0, 'EUR'), 0);
});

test('average monthly spending nets refunds', () => {
  const rows = [
    tx({ date: '2026-09-02', type: 'expense', amount: 200 }),
    tx({ date: '2026-09-03', type: 'refund', amount: 50 }),
    tx({ date: '2026-08-02', type: 'expense', amount: 100 }),
  ];
  assert.equal(calculateAverageMonthlySpending(rows, '2026-09', 2, 'EUR'), 12500); // (15000 + 10000) / 2
});

/* ─────────────────────────── receivables ─────────────────────────── */

test('receivables split overdue from upcoming and ignore non-open rows', () => {
  const rows = [
    pending({ amountCents: 10000, dueDate: '2026-09-01' }), // overdue
    pending({ amountCents: 20000, dueDate: '2026-09-30' }), // upcoming
    pending({ amountCents: 30000 }), // no due date → upcoming
    pending({ amountCents: 40000, status: 'paid' }), // closed
    pending({ amountCents: 50000, currency: 'USD' }), // other bucket
  ];
  const r = calculateReceivables(rows, '2026-09-26', 'EUR');
  assert.equal(r.overdueCents, 10000);
  assert.equal(r.upcomingCents, 50000);
  assert.equal(r.outstandingCents, 60000);
  assert.equal(r.overdueCount, 1);
  assert.equal(r.upcomingCount, 2);
});

/* ─────────────────────────── budget / runway ─────────────────────────── */

test('budget utilization is per category and total, zero-limit safe', () => {
  const budget: Budget = {
    month: '2026-09',
    protectedReserveCents: 100000,
    categories: [
      { name: 'Food', limitCents: 10000, spentCents: 12000 },
      { name: 'Fuel', limitCents: 0, spentCents: 500 },
    ],
  };
  const result = calculateBudgetUtilization(budget);
  assert.equal(result.categories[0].utilizationPercent, 120);
  assert.equal(result.categories[0].overBudget, true);
  assert.equal(result.categories[0].remainingCents, -2000);
  assert.equal(result.categories[1].utilizationPercent, 0);
  assert.equal(result.total.limitCents, 10000);
  assert.equal(result.total.spentCents, 12500);
});

test('cash runway is null when not burning money, 0 when broke', () => {
  assert.equal(calculateCashRunwayMonths(100000, 50000), 2);
  assert.equal(calculateCashRunwayMonths(100000, 0), null);
  assert.equal(calculateCashRunwayMonths(0, 50000), 0);
});

/* ─────────────────────────── breakdowns ─────────────────────────── */

test('breakdown aggregates, computes share and sorts descending', () => {
  const result = breakdown([
    { label: 'A', amountCents: 100 },
    { label: 'B', amountCents: 300 },
    { label: 'A', amountCents: 100 },
  ]);
  assert.equal(result[0].label, 'B');
  assert.equal(result[0].sharePercent, 60);
  assert.equal(result[1].label, 'A');
  assert.equal(result[1].count, 2);
  assert.equal(result[1].sharePercent, 40);
});

test('breakdown is bounded', () => {
  const rows = Array.from({ length: 50 }, (_, i) => ({ label: `L${i}`, amountCents: 50 - i }));
  assert.equal(breakdown(rows, 10).length, 10);
});

test('income by client falls back to category then description', () => {
  const rows = [
    tx({ type: 'income', amount: 100, client: 'Acme' }),
    tx({ type: 'income', amount: 50, category: 'Contracting' }),
    tx({ type: 'income', amount: 25, category: '', description: 'Cash gift' }),
  ];
  const result = incomeByClient(rows, 'EUR');
  assert.equal(result[0].label, 'Acme');
  assert.equal(result[1].label, 'Contracting');
  assert.equal(result[2].label, 'Cash gift');
});

test('expense by category nets refunds as negative amounts', () => {
  const rows = [
    tx({ type: 'expense', amount: 100, category: 'Food' }),
    tx({ type: 'refund', amount: 20, category: 'Food' }),
    tx({ type: 'expense', amount: 30, category: 'Fuel' }),
  ];
  const result = expenseByCategory(rows, 'EUR');
  assert.equal(result[0].label, 'Food');
  assert.equal(result[0].amountCents, 8000);
  assert.equal(result[1].label, 'Fuel');
  assert.equal(result[1].amountCents, 3000);
});

/* ─────────────────────────── car goal ─────────────────────────── */

test('car goal uses the slower of minimum vs actual pace and estimates the month', () => {
  const projection = calculateCarGoalProjection(100000, 500000, 50000, 0, '2026-09');
  assert.equal(projection.remainingCents, 400000);
  assert.equal(projection.monthsRemaining, 8);
  assert.equal(projection.estimatedMonth, '2027-05');
  assert.equal(projection.percent, 20);
});

test('car goal prefers the faster actual pace but never claims it is behind', () => {
  const projection = calculateCarGoalProjection(100000, 500000, 10000, 100000, '2026-09');
  assert.equal(projection.monthsRemaining, 4);
  assert.equal(projection.onTrack, true);
});

test('car goal with no contribution rate yields no estimate instead of a fake one', () => {
  const projection = calculateCarGoalProjection(100000, 500000, 0, 0, '2026-09');
  assert.equal(projection.monthsRemaining, null);
  assert.equal(projection.estimatedMonth, null);
});

test('a completed car goal reports zero remaining', () => {
  const projection = calculateCarGoalProjection(600000, 500000, 5000, 0, '2026-09');
  assert.equal(projection.remainingCents, 0);
  assert.equal(projection.percent, 100);
  assert.equal(projection.monthsRemaining, 0);
});
