import type { Currency, Transaction, TransactionType } from './types.ts';

/**
 * Classification rules (docs/architecture.md "Data rules"):
 * - transfers, card holds (pending authorizations), currency exchanges and
 *   reconciliations are NEVER income or spending.
 * - refunds are tracked separately so they can offset spending.
 */
const NON_CASHFLOW_TYPES: TransactionType[] = ['transfer', 'currencyExchange', 'cardHold', 'reconciliation', 'pending'];

/** Open statuses across the real Sheet vocabulary (EN + SQ, diacritics optional). */
const OPEN_STATUSES = new Set([
  'open',
  'pending',
  'active',
  'aktiv',
  'aktive',
  'unpaid',
  'holle',
  'hapur',
  'ne pritje',
  'e papaguar',
]);

export const normalizeStatus = (status: string): string =>
  status
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

export const isOpenStatus = (status: string): boolean => OPEN_STATUSES.has(normalizeStatus(status));

export const isIncomeRecord = (t: Transaction): boolean => t.type === 'income';

/** Voided / cancelled app records never affect any figure. */
export const isVoided = (t: Transaction): boolean => normalizeStatus(t.status ?? 'active') !== 'active';

export const isSpendingRecord = (t: Transaction): boolean => t.type === 'expense' && !isVoided(t);

export const isRefundRecord = (t: Transaction): boolean => t.type === 'refund' && !isVoided(t);

export const isCashflowRecord = (t: Transaction): boolean => !NON_CASHFLOW_TYPES.includes(t.type);

/** `YYYY-MM` month of an ISO date. */
export const monthOf = (date: string): string => date.slice(0, 7);

export const byCurrency = (rows: Transaction[], currency: Currency): Transaction[] =>
  rows.filter((r) => r.currency === currency);

/** Inclusive `YYYY-MM-DD` window helper used by every range calculation. */
export const inDateRange = (date: string, startDate: string, endDate: string): boolean =>
  date >= startDate && date <= endDate;
