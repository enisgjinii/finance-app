import { sumCents } from './money.ts';
import { addDays, addMonths, calculateAverageMonthlyIncome, calculateAverageMonthlySpending, daysBetween } from './calculations.ts';
import { inDateRange, isOpenStatus, monthOf } from './rules.ts';
import type { Budget, Currency, Invoice, PendingPayment, RecurringRule, RecurrenceFrequency, Transaction } from './types.ts';

/**
 * Cash-flow forecast. Every line is explicitly classified:
 *
 * - `known`    — a dated obligation from real data (pending payment, invoice
 *                due date, recurring rule with a next-due date).
 * - `estimated`— derived from a trailing average. Never presented as fact.
 *
 * The forecast is a projection, not a promise: `confidence` and the
 * `estimatedSharePercent` tell the caller how much of the horizon is guesswork.
 */

export type ForecastItem = {
  label: string;
  date: string;
  amountCents: number;
  currency: Currency;
  kind: 'known' | 'estimated';
  category: 'inflow' | 'outflow';
  source: 'pending' | 'invoice' | 'recurring' | 'average';
};

export type ForecastHorizon = {
  days: number;
  /** `YYYY-MM-DD` inclusive end of the horizon. */
  endDate: string;
  startDate: string;
  knownInflowCents: number;
  estimatedInflowCents: number;
  knownOutflowCents: number;
  estimatedOutflowCents: number;
  projectedBalanceCents: number;
  /** 0-100. Share of the horizon backed by real dated data. */
  confidence: number;
  estimatedSharePercent: number;
  items: ForecastItem[];
};

export type ForecastInput = {
  asOf: string;
  startingBalanceCents: number;
  currency: Currency;
  transactions: Transaction[];
  pending?: PendingPayment[];
  invoices?: Invoice[];
  recurring?: RecurringRule[];
  budget?: Budget;
};

const MAX_ITEMS = 200;

/** Next occurrence of a recurring rule at or after `asOf`, bounded by `horizonEnd`. */
export const nextOccurrence = (rule: RecurringRule, asOf: string, horizonEnd: string): string | null => {
  let cursor = rule.nextDueDate >= asOf ? rule.nextDueDate : asOf;
  // Recurring rows can be stale; advance until the next date is inside the window.
  for (let i = 0; i < 64; i += 1) {
    if (cursor > horizonEnd) return null;
    if (cursor >= asOf) return cursor;
    cursor = advanceRecurring(cursor, rule.frequency);
  }
  return null;
};

export const advanceRecurring = (iso: string, frequency: RecurrenceFrequency): string => {
  switch (frequency) {
    case 'weekly':
      return addDays(iso, 7);
    case 'yearly':
      return addMonths(iso, 12);
    case 'quarterly':
      return addMonths(iso, 3);
    case 'monthly':
    default:
      return addMonths(iso, 1);
  }
};

/**
 * Project balances for 7/30/90 days. `horizons` is configurable so the same
 * pure function serves the dashboard (30d), MCP and the web Forecast view.
 */
export const calculateForecast = (input: ForecastInput, horizons: number[] = [7, 30, 90]): ForecastHorizon[] => {
  const { asOf, startingBalanceCents, currency, transactions, pending = [], invoices = [], recurring = [], budget } = input;
  const month = monthOf(asOf);
  const avgMonthlyIncomeCents = calculateAverageMonthlyIncome(transactions, month, 3, currency);
  const avgMonthlySpendingCents = calculateAverageMonthlySpending(transactions, month, 3, currency);
  const budgetOutflowCents = budget
    ? Math.max(0, sumCents(budget.categories.filter((c) => c.limitCents > c.spentCents).map((c) => c.limitCents - c.spentCents)))
    : 0;

  return horizons.map((days) => {
    const startDate = asOf;
    const endDate = addDays(asOf, days - 1);
    const items: ForecastItem[] = [];

    for (const p of pending) {
      if (p.currency !== currency || !isOpenStatus(p.status)) continue;
      const date = p.dueDate ?? asOf;
      if (!inDateRange(date, startDate, endDate)) continue;
      items.push({
        label: p.client || 'Pending payment',
        date,
        amountCents: p.amountCents,
        currency,
        kind: 'known',
        category: 'inflow',
        source: 'pending',
      });
    }

    for (const invoice of invoices) {
      if (invoice.currency !== currency || invoice.status === 'paid' || invoice.status === 'cancelled' || invoice.status === 'draft') continue;
      if (!inDateRange(invoice.dueDate, startDate, endDate)) continue;
      items.push({
        label: `${invoice.invoiceNumber} · ${invoice.clientName}`,
        date: invoice.dueDate,
        amountCents: invoice.remainingCents,
        currency,
        kind: 'known',
        category: 'inflow',
        source: 'invoice',
      });
    }

    for (const rule of recurring) {
      if (!rule.active || rule.currency !== currency) continue;
      const date = nextOccurrence(rule, startDate, endDate);
      if (!date) continue;
      items.push({
        label: rule.name,
        date,
        amountCents: rule.amountCents,
        currency,
        kind: 'known',
        category: 'outflow',
        source: 'recurring',
      });
    }

    // Estimated inflow: spread the 3-month income average across the horizon.
    if (avgMonthlyIncomeCents > 0) {
      const share = days / 30;
      items.push({
        label: 'Expected income (3-month average)',
        date: endDate,
        amountCents: Math.round(avgMonthlyIncomeCents * share),
        currency,
        kind: 'estimated',
        category: 'inflow',
        source: 'average',
      });
    }

    // Estimated outflow: the larger of trailing average and unspent budget.
    const dailyAverageOutflow = Math.max(
      avgMonthlySpendingCents > 0 ? Math.round(avgMonthlySpendingCents * (days / 30)) : 0,
      budgetOutflowCents > 0 ? Math.round((budgetOutflowCents / Math.max(1, daysBetween(startDate, endDate) + 1)) * days) : 0,
    );
    if (dailyAverageOutflow > 0) {
      items.push({
        label: 'Expected spending (trailing average)',
        date: endDate,
        amountCents: dailyAverageOutflow,
        currency,
        kind: 'estimated',
        category: 'outflow',
        source: 'average',
      });
    }

    const knownInflowCents = sumCents(items.filter((i) => i.kind === 'known' && i.category === 'inflow').map((i) => i.amountCents));
    const estimatedInflowCents = sumCents(items.filter((i) => i.kind === 'estimated' && i.category === 'inflow').map((i) => i.amountCents));
    const knownOutflowCents = sumCents(items.filter((i) => i.kind === 'known' && i.category === 'outflow').map((i) => i.amountCents));
    const estimatedOutflowCents = sumCents(items.filter((i) => i.kind === 'estimated' && i.category === 'outflow').map((i) => i.amountCents));

    const gross = knownInflowCents + estimatedInflowCents + knownOutflowCents + estimatedOutflowCents;
    const knownShare = gross > 0 ? Math.round(((knownInflowCents + knownOutflowCents) / gross) * 100) : 100;

    return {
      days,
      startDate,
      endDate,
      knownInflowCents,
      estimatedInflowCents,
      knownOutflowCents,
      estimatedOutflowCents,
      projectedBalanceCents: startingBalanceCents + knownInflowCents + estimatedInflowCents - knownOutflowCents - estimatedOutflowCents,
      // 100% confidence only when nothing is estimated at all.
      confidence: Math.max(0, Math.min(100, knownShare)),
      estimatedSharePercent: 100 - knownShare,
      items: items
        .sort((a, b) => a.date.localeCompare(b.date) || a.category.localeCompare(b.category))
        .slice(0, MAX_ITEMS),
    };
  });
};

/**
 * Projected end-of-month cash: known + estimated flow over the remaining days
 * of `month`, applied to the starting balance. Pure and testable.
 */
export const calculateProjectedEndOfMonth = (
  startingBalanceCents: number,
  month: string,
  asOf: string,
  forecast30: ForecastHorizon,
): number => {
  const monthEnd = `${month}-31`;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const endDate = `${month}-${String(lastDay).padStart(2, '0')}`;
  // 0 when the month has already ended: +1 inside the max so a past month
  // contributes nothing instead of a phantom final day.
  const remainingDays = Math.max(0, daysBetween(asOf, endDate) + 1);
  const elapsed = Math.max(1, forecast30.days);
  const scale = Math.min(1, remainingDays / elapsed);
  const net =
    forecast30.knownInflowCents * scale +
    forecast30.estimatedInflowCents * scale -
    forecast30.knownOutflowCents * scale -
    forecast30.estimatedOutflowCents * scale;
  void monthEnd;
  return startingBalanceCents + Math.round(net);
};

/** Aging buckets for the receivables view. `asOf` is `YYYY-MM-DD`. */
export const receivablesAging = (pending: PendingPayment[], asOf: string, currency: Currency) => {
  const buckets = { current: 0, d1to30: 0, d31to60: 0, d60plus: 0 };
  for (const p of pending) {
    if (p.currency !== currency || !isOpenStatus(p.status)) continue;
    const overdueDays = p.dueDate ? daysBetween(p.dueDate, asOf) : 0;
    if (overdueDays <= 0) buckets.current += p.amountCents;
    else if (overdueDays <= 30) buckets.d1to30 += p.amountCents;
    else if (overdueDays <= 60) buckets.d31to60 += p.amountCents;
    else buckets.d60plus += p.amountCents;
  }
  return buckets;
};
