import { sumCents, toCents } from './money.ts';
import { byCurrency, inDateRange, isIncomeRecord, isOpenStatus, isRefundRecord, isSpendingRecord, monthOf } from './rules.ts';
import type { Account, Budget, Currency, Debt, PendingPayment, Transaction } from './types.ts';

/** All calculations return INTEGER CENTS. Never accumulate floats for money. */

const CURRENCIES: Currency[] = ['EUR', 'USD'];

/** Sum of account balances flagged includeInTotal, per currency. EUR and USD are never merged. */
export const calculateTotalBalance = (accounts: Account[]): Partial<Record<Currency, number>> => {
  const out: Partial<Record<Currency, number>> = {};
  for (const currency of CURRENCIES) {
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
export const calculateNetCashflow = (transactions: Transaction[], month: string): Partial<Record<Currency, number>> => {
  const out: Partial<Record<Currency, number>> = {};
  for (const currency of CURRENCIES) {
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

/* ───────────────────────────── date helpers (pure, UTC-anchored) ───────────────────────────── */

/** `YYYY-MM-DD` for a Date, using UTC fields. Never uses local time. */
export const isoDate = (date: Date): string => date.toISOString().slice(0, 10);

/** Add whole days to an ISO date without touching timezones. */
export const addDays = (iso: string, days: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  return isoDate(new Date(Date.UTC(y, m - 1, d + days)));
};

/** Add whole months, clamping to the last valid day (Jan 31 + 1mo = Feb 28/29). */
export const addMonths = (iso: string, months: number): string => {
  const [y, m, d] = iso.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  return isoDate(new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth(), Math.min(d, lastDay))));
};

export const daysBetween = (fromIso: string, toIso: string): number => {
  const [fy, fm, fd] = fromIso.split('-').map(Number);
  const [ty, tm, td] = toIso.split('-').map(Number);
  return Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(fy, fm - 1, fd)) / 86_400_000);
};

/** Every `YYYY-MM` from `fromMonth` up to and including `toMonth`. */
export const monthRange = (fromMonth: string, toMonth: string): string[] => {
  const out: string[] = [];
  let [y, m] = fromMonth.split('-').map(Number);
  const [ty, tm] = toMonth.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m += 1;
    if (m > 12) { m = 1; y += 1; }
  }
  return out;
};

/* ───────────────────────────── analytics ───────────────────────────── */

export type RollingWindow = { days: number; incomeCents: number; spendingCents: number; netCents: number };

/** Income, spending and net over an inclusive day window, per currency. */
export const calculateRollingWindow = (
  transactions: Transaction[],
  asOf: string,
  days: number,
  currency: Currency,
): RollingWindow => {
  const start = addDays(asOf, -(days - 1));
  const scoped = byCurrency(transactions, currency).filter((t) => inDateRange(t.date, start, asOf));
  const incomeCents = sumCents(scoped.filter(isIncomeRecord).map((t) => toCents(t.amount)));
  const spend = sumCents(scoped.filter(isSpendingRecord).map((t) => toCents(t.amount)));
  const refunds = sumCents(scoped.filter(isRefundRecord).map((t) => toCents(t.amount)));
  const spendingCents = spend - refunds;
  return { days, incomeCents, spendingCents, netCents: incomeCents - spendingCents };
};

export type YearToDate = { incomeCents: number; expenseCents: number; netCents: number; savingsRatePercent: number };

/** Year-to-date figures plus savings rate. Returns 0% rather than NaN on empty periods. */
export const calculateYearToDate = (transactions: Transaction[], year: string, currency: Currency): YearToDate => {
  const prefix = `${year}-`;
  const scoped = byCurrency(transactions, currency).filter((t) => t.date.startsWith(prefix));
  const incomeCents = sumCents(scoped.filter(isIncomeRecord).map((t) => toCents(t.amount)));
  const spend = sumCents(scoped.filter(isSpendingRecord).map((t) => toCents(t.amount)));
  const refunds = sumCents(scoped.filter(isRefundRecord).map((t) => toCents(t.amount)));
  const expenseCents = spend - refunds;
  return {
    incomeCents,
    expenseCents,
    netCents: incomeCents - expenseCents,
    savingsRatePercent: incomeCents > 0 ? Math.max(0, Math.min(100, ((incomeCents - expenseCents) / incomeCents) * 100)) : 0,
  };
};

/**
 * Average monthly income over the trailing `months` complete-or-current months
 * ending at `month`. Months with no income count as zero (not skipped), so a
 * quiet month correctly lowers the average.
 */
export const calculateAverageMonthlyIncome = (transactions: Transaction[], month: string, months: number, currency: Currency): number => {
  if (months <= 0) return 0;
  const first = addMonths(`${month}-01`, -(months - 1)).slice(0, 7);
  const buckets = monthRange(first, month);
  if (!buckets.length) return 0;
  const total = buckets.reduce((sum, m) => sum + calculateMonthlyIncome(transactions, m, currency), 0);
  return Math.round(total / buckets.length);
};

/** Same as income above, for spending. */
export const calculateAverageMonthlySpending = (transactions: Transaction[], month: string, months: number, currency: Currency): number => {
  if (months <= 0) return 0;
  const first = addMonths(`${month}-01`, -(months - 1)).slice(0, 7);
  const buckets = monthRange(first, month);
  if (!buckets.length) return 0;
  const total = buckets.reduce((sum, m) => sum + calculateMonthlySpending(transactions, m, currency), 0);
  return Math.round(total / buckets.length);
};

export type Receivables = {
  outstandingCents: number;
  overdueCents: number;
  upcomingCents: number;
  overdueCount: number;
  upcomingCount: number;
};

/** Open receivables split into overdue (past due date) and upcoming. */
export const calculateReceivables = (pending: PendingPayment[], asOf: string, currency: Currency): Receivables => {
  const open = pending.filter((p) => p.currency === currency && isOpenStatus(p.status));
  let overdueCents = 0;
  let upcomingCents = 0;
  let overdueCount = 0;
  let upcomingCount = 0;
  for (const p of open) {
    if (p.dueDate && p.dueDate < asOf) {
      overdueCents += p.amountCents;
      overdueCount += 1;
    } else {
      upcomingCents += p.amountCents;
      upcomingCount += 1;
    }
  }
  return { outstandingCents: overdueCents + upcomingCents, overdueCents, upcomingCents, overdueCount, upcomingCount };
};

export type BudgetUtilization = {
  limitCents: number;
  spentCents: number;
  remainingCents: number;
  utilizationPercent: number;
  overBudget: boolean;
  name: string;
};

/** Per-category and overall budget utilization, guarded against a zero total limit. */
export const calculateBudgetUtilization = (budget: Budget): { categories: BudgetUtilization[]; total: BudgetUtilization } => {
  const categories = budget.categories.map((c) => {
    const limitCents = c.limitCents;
    const utilizationPercent = limitCents > 0 ? Math.min(999, Math.round((c.spentCents / limitCents) * 1000) / 10) : 0;
    return {
      name: c.name,
      limitCents,
      spentCents: c.spentCents,
      remainingCents: limitCents - c.spentCents,
      utilizationPercent,
      overBudget: c.spentCents > limitCents,
    };
  });
  const limitCents = sumCents(categories.map((c) => c.limitCents));
  const spentCents = sumCents(categories.map((c) => c.spentCents));
  const utilizationPercent = limitCents > 0 ? Math.min(999, Math.round((spentCents / limitCents) * 1000) / 10) : 0;
  return {
    categories,
    total: {
      name: 'total',
      limitCents,
      spentCents,
      remainingCents: limitCents - spentCents,
      utilizationPercent,
      overBudget: spentCents > limitCents,
    },
  };
};

/** Months of runway at the current average burn. `null` when not burning money. */
export const calculateCashRunwayMonths = (availableCents: number, averageMonthlySpendingCents: number): number | null => {
  if (availableCents <= 0) return 0;
  if (averageMonthlySpendingCents <= 0) return null; // cash-flow positive: runway is unbounded
  return Math.max(0, Math.round((availableCents / averageMonthlySpendingCents) * 10) / 10);
};

export type BreakdownEntry = { label: string; amountCents: number; sharePercent: number; count: number };

/** Grouped totals with share percentages, sorted descending. Bounded result count. */
export const breakdown = (
  rows: { amountCents: number; label: string }[],
  limit = 25,
): BreakdownEntry[] => {
  const grouped = new Map<string, { amountCents: number; count: number }>();
  for (const row of rows) {
    const entry = grouped.get(row.label) ?? { amountCents: 0, count: 0 };
    entry.amountCents += row.amountCents;
    entry.count += 1;
    grouped.set(row.label, entry);
  }
  const total = sumCents([...grouped.values()].map((g) => g.amountCents));
  return [...grouped.entries()]
    .map(([label, g]) => ({
      label,
      amountCents: g.amountCents,
      count: g.count,
      sharePercent: total > 0 ? Math.round((g.amountCents / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.amountCents - a.amountCents)
    .slice(0, limit);
};

/** Income grouped by client (falls back to the description for legacy rows). */
export const incomeByClient = (transactions: Transaction[], currency: Currency, limit = 25): BreakdownEntry[] => {
  const rows = byCurrency(transactions, currency)
    .filter(isIncomeRecord)
    .map((t) => ({ label: t.client?.trim() || t.category || t.description || 'Uncategorised', amountCents: toCents(t.amount) }));
  return breakdown(rows, limit);
};

/** Income grouped by project. */
export const incomeByProject = (transactions: Transaction[], currency: Currency, limit = 25): BreakdownEntry[] => {
  const rows = byCurrency(transactions, currency)
    .filter(isIncomeRecord)
    .map((t) => ({ label: t.project?.trim() || t.category || t.description || 'Uncategorised', amountCents: toCents(t.amount) }));
  return breakdown(rows, limit);
};

/** Spending grouped by category. */
export const expenseByCategory = (transactions: Transaction[], currency: Currency, limit = 25): BreakdownEntry[] => {
  const scoped = byCurrency(transactions, currency);
  const spend = scoped.filter(isSpendingRecord).map((t) => ({ label: t.category || 'Uncategorised', amountCents: toCents(t.amount) }));
  const refunds = scoped.filter(isRefundRecord).map((t) => ({ label: t.category || 'Uncategorised', amountCents: -toCents(t.amount) }));
  return breakdown([...spend, ...refunds], limit);
};

export type CarGoalProjection = {
  currentCents: number;
  targetCents: number;
  remainingCents: number;
  percent: number;
  minimumMonthlyCents: number;
  monthsRemaining: number | null;
  /** `YYYY-MM` estimate, or `null` when progress is not being made. */
  estimatedMonth: string | null;
  onTrack: boolean;
};

/**
 * Car-goal progress and completion estimate. Uses the larger of the
 * user-configured minimum monthly contribution and the recent average, so an
 * optimistic number never replaces a slower actual pace.
 */
export const calculateCarGoalProjection = (
  currentCents: number,
  targetCents: number,
  minimumMonthlyCents: number,
  actualMonthlySavingCents: number,
  asOfMonth: string,
): CarGoalProjection => {
  const progress = calculateGoalProgress(currentCents, targetCents);
  const pace = Math.max(minimumMonthlyCents, actualMonthlySavingCents);
  const monthsRemaining = pace > 0 ? Math.ceil(progress.remainingCents / pace) : null;
  return {
    currentCents,
    targetCents,
    remainingCents: progress.remainingCents,
    percent: Math.round(progress.percent * 10) / 10,
    minimumMonthlyCents,
    monthsRemaining,
    estimatedMonth: monthsRemaining === null ? null : addMonths(`${asOfMonth}-01`, monthsRemaining).slice(0, 7),
    onTrack: pace >= minimumMonthlyCents && monthsRemaining !== null,
  };
};

/** Estimated completion date from an explicit monthly pace. Re-exported for MCP parity. */
export const estimateCompletionDate = (remainingCents: number, monthlyCents: number, asOfMonth: string): string | null =>
  monthlyCents > 0 ? addMonths(`${asOfMonth}-01`, Math.ceil(remainingCents / monthlyCents)).slice(0, 7) : null;
