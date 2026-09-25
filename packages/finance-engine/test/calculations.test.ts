import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateTotalBalance,
  calculateMonthlyIncome,
  calculateMonthlySpending,
  calculatePendingByCurrency,
  calculateDebtTotal,
  calculateNetCashflow,
  calculateGoalProgress,
  calculateAvailableMoney,
} from '../src/calculations.ts';
import type { Account, Debt, PendingPayment, Transaction } from '../src/types.ts';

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

const account = (over: Partial<Account> = {}): Account => ({
  id: 'a',
  name: 'acct',
  type: 'Bank',
  source: 'sheet',
  balanceCents: 0,
  currency: 'EUR',
  includeInTotal: true,
  status: 'active',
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

const debt = (over: Partial<Debt> = {}): Debt => ({
  id: 'd',
  creditor: 'cr',
  type: 'personal',
  originalAmountCents: 100000,
  remainingAmountCents: 37500,
  interestRate: 0,
  minimumPaymentCents: 5000,
  status: 'active',
  percentagePaid: 62.5,
  priority: 'medium',
  ...over,
});

test('calculateTotalBalance only sums includeInTotal and keeps currencies separate', () => {
  const total = calculateTotalBalance([
    account({ balanceCents: 15633 }),
    account({ balanceCents: 159 }),
    account({ balanceCents: 245000, currency: 'USD' }),
    account({ balanceCents: 999999, includeInTotal: false }),
  ]);
  assert.equal(total.EUR, 15792);
  assert.equal(total.USD, 245000);
});

test('calculateMonthlyIncome filters by month and currency', () => {
  const rows = [
    tx({ type: 'income', amount: 850, date: '2026-09-23' }),
    tx({ type: 'income', amount: 1000, date: '2026-08-23' }),
    tx({ type: 'income', amount: 500, date: '2026-09-01', currency: 'USD' }),
  ];
  assert.equal(calculateMonthlyIncome(rows, '2026-09', 'EUR'), 85000);
  assert.equal(calculateMonthlyIncome(rows, '2026-09', 'USD'), 50000);
});

test('calculateMonthlySpending excludes transfers, holds and exchanges; refunds offset', () => {
  const rows = [
    tx({ type: 'expense', amount: 74.2 }),
    tx({ type: 'expense', amount: 58.5 }),
    tx({ type: 'transfer', amount: 100 }),
    tx({ type: 'cardHold', amount: 42 }),
    tx({ type: 'currencyExchange', amount: 200 }),
    tx({ type: 'refund', amount: 20 }),
    tx({ type: 'expense', amount: 999, date: '2026-08-01' }),
  ];
  assert.equal(calculateMonthlySpending(rows, '2026-09', 'EUR'), 7420 + 5850 - 2000);
});

test('calculatePendingByCurrency never merges EUR and USD', () => {
  const result = calculatePendingByCurrency([
    pending({ amountCents: 100000, client: 'A' }),
    pending({ amountCents: 75000, client: 'B' }),
    pending({ amountCents: 245000, currency: 'USD', client: 'C' }),
    pending({ amountCents: 50000, status: 'paid' }),
  ]);
  assert.equal(result.EUR, 175000);
  assert.equal(result.USD, 245000);
  assert.equal((result.EUR ?? 0) + (result.USD ?? 0), 420000); // separate buckets, no implicit conversion
});

test('calculateDebtTotal sums only active debts', () => {
  assert.equal(calculateDebtTotal([debt(), debt({ status: 'settled' })]), 37500);
});

test('calculateNetCashflow returns per-currency net in cents', () => {
  const rows = [tx({ type: 'income', amount: 1113.8 }), tx({ type: 'expense', amount: 3.8 })];
  assert.equal(calculateNetCashflow(rows, '2026-09').EUR, 111000);
});

test('calculateGoalProgress clamps and guards zero target', () => {
  assert.deepEqual(calculateGoalProgress(109420, 2500000), { percent: 4.3768, remainingCents: 2390580 });
  assert.equal(calculateGoalProgress(3000000, 2500000).percent, 100);
  assert.equal(calculateGoalProgress(100, 0).percent, 0);
});

test('calculateAvailableMoney subtracts protected reserve, floors at zero', () => {
  assert.equal(calculateAvailableMoney({ EUR: 246920 }, 100000), 146920);
  assert.equal(calculateAvailableMoney({ EUR: 50000 }, 100000), 0);
});
