import type { Currency, Transaction, TransactionType } from './types.ts';

/**
 * Classification rules (docs/architecture.md "Data rules"):
 * - transfers, card holds (pending authorizations), currency exchanges and
 *   reconciliations are NEVER income or spending.
 * - refunds are tracked separately so they can offset spending.
 */
const NON_CASHFLOW_TYPES: TransactionType[] = ['transfer', 'currencyExchange', 'cardHold', 'reconciliation', 'pending'];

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

const normalizeStatus = (status: string): string =>
  status
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();

export const isOpenStatus = (status: string): boolean => OPEN_STATUSES.has(normalizeStatus(status));

export const isIncomeRecord = (t: Transaction): boolean => t.type === 'income';

export const isSpendingRecord = (t: Transaction): boolean => t.type === 'expense';

export const isRefundRecord = (t: Transaction): boolean => t.type === 'refund';

export const isCashflowRecord = (t: Transaction): boolean => !NON_CASHFLOW_TYPES.includes(t.type);

export const monthOf = (date: string): string => date.slice(0, 7);

export const byCurrency = (rows: Transaction[], currency: Currency): Transaction[] =>
  rows.filter((r) => r.currency === currency);
