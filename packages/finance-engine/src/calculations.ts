import { sumCents, toCents } from './money.ts';
import { byCurrency, isOpenStatus, isRefundRecord, isSpendingRecord, isIncomeRecord, monthOf } from './rules.ts';
import type { Account, Currency, Debt, PendingPayment, Transaction } from './types.ts';

/** All calculations return INTEGER CENTS. Never accumulate floats for money. */

/** Sum of account balances flagged includeInTotal, per currency. EUR and USD are never merged. */
export const calculateTotalBalance = (accounts: Account[]): Partial<Record<Currency, number>> => {
  const out: Partial<Record<Currency, number>> = {};
  for (const currency of ['EUR', 'USD'] as Currency[]) {
    const rows = accounts.filter((a) => a.includeInTotal && a.currency === currency);
    if (rows.length) out[currency] = sumCents(rows.map((a) => a.balanceCents));
  }
  return out;
};

/** Income for a `YYYY-MM` month, one currency only. */
export const calculateMonthlyIncome = (transactions: Transaction[], month: string, currency: Currency): number =>
  sumCents(
    transactions
      .filter((t) => isIncomeRecord(t) && t.currency === currency && monthOf(t.date) === month)
      .map((t) => toCents(t.amount)),
  );

/** Spending for a month: expenses minus refunds. Transfers/exchanges/holds are not present as expense rows. */
export const calculateMonthlySpending = (transactions: Transaction[], month: string, currency: Currency): number => {
  const scoped = byCurrency(transactions, currency).filter((t) => monthOf(t.date) === month);
  const spend = sumCents(scoped.filter(isSpendingRecord).map((t) => toCents(t.amount)));
  const refunds = sumCents(scoped.filter(isRefundRecord).map((t) => toCents(t.amount)));
  return spend - refunds;
};

/** Pending client money grouped strictly by currency (never merged). */
export const calculatePendingByCurrency = (pending: PendingPayment[]): Partial<Record<Currency, number>> => {
  const out: Partial<Record<Currency, number>> = {};
  for (const p of pending) {
    if (!isOpenStatus(p.status)) continue;
    out[p.currency] = (out[p.currency] ?? 0) + p.amountCents;
  }
  return out;
};

/** Remaining balance of active debts (EUR ledger). */
export const calculateDebtTotal = (debts: Debt[]): number =>
  sumCents(debts.filter((d) => isOpenStatus(d.status)).map((d) => d.remainingAmountCents));

/** income - spending for a month, per currency, in cents. */
export const calculateNetCashflow = (
  transactions: Transaction[],
  month: string,
): Partial<Record<Currency, number>> => {
  const out: Partial<Record<Currency, number>> = {};
  for (const currency of ['EUR', 'USD'] as Currency[]) {
    const income = calculateMonthlyIncome(transactions, month, currency);
    const spending = calculateMonthlySpending(transactions, month, currency);
    if (income || spending) out[currency] = income - spending;
  }
  return out;
};

/** Goal completion percent + remaining amount. Guarded against divide-by-zero. */
export const calculateGoalProgress = (
  currentCents: number,
  targetCents: number,
): { percent: number; remainingCents: number } => ({
  percent: targetCents > 0 ? Math.min(100, (currentCents / targetCents) * 100) : 0,
  remainingCents: Math.max(0, targetCents - currentCents),
});

/** Total balance minus the protected reserve, per currency. */
export const calculateAvailableMoney = (
  totalBalance: Partial<Record<Currency, number>>,
  protectedReserveCents: number,
  currency: Currency = 'EUR',
): number => Math.max(0, (totalBalance[currency] ?? 0) - protectedReserveCents);

const OPEN_STATUSES = ['open', 'pending', 'active', 'unpaid', 'hollë', 'hapur'];
const isOpen = (status: string): boolean => OPEN_STATUSES.includes(status.trim().toLowerCase());
