import type { Currency } from './types.ts';

/** Convert a decimal amount to integer cents. Single boundary where floats are allowed. */
export const toCents = (amount: number): number => Math.round(amount * 100);

/** Convert integer cents back to a decimal amount for display only. */
export const fromCents = (cents: number): number => cents / 100;

/** Sum integer cents without float drift. */
export const sumCents = (values: number[]): number => values.reduce((s, v) => s + v, 0);

/** Format integer cents as currency. */
export const formatCents = (cents: number, currency: Currency = 'EUR'): string =>
  new Intl.NumberFormat('en-IE', { style: 'currency', currency, maximumFractionDigits: 2 }).format(cents / 100);

/** Legacy display helper kept for existing UI call sites (decimal input). */
export const formatMoney = (amount: number, currency: Currency = 'EUR'): string =>
  new Intl.NumberFormat('en-IE', { style: 'currency', currency, maximumFractionDigits: 2 }).format(amount);
