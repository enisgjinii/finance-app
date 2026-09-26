import { sumCents } from './money.ts';
import { addDays } from './calculations.ts';
import type { Currency, Invoice, InvoiceLineItem, InvoicePayment, InvoiceStatus } from './types.ts';

/**
 * Invoice arithmetic. Every monetary value is integer cents. Quantities are
 * stored as `quantityMilli` (thousandths) so fractional line items are exact —
 * 0.333 units of a €1000 item is 33300 cents, not 33299.
 */

export type LineItemInput = {
  id?: string;
  description: string;
  quantityMilli: number;
  unitPriceCents: number;
  taxRateBasisPoints?: number;
};

const MAX_QTY_MILLI = 1_000_000_000;
const MAX_PRICE_CENTS = 100_000_000_000;

/**
 * lineTotal = round(quantityMilli * unitPriceCents / 1000).
 * Integer-only, so 0.1 * 3 is exactly 0.3.
 */
export const lineTotalCents = (quantityMilli: number, unitPriceCents: number): number => {
  const q = Math.max(0, Math.min(MAX_QTY_MILLI, Math.round(quantityMilli)));
  const p = Math.max(0, Math.min(MAX_PRICE_CENTS, Math.round(unitPriceCents)));
  return Math.round((q * p) / 1000);
};

/** Tax on one line: basis points (100 = 1%) applied to the line total. */
export const lineTaxCents = (lineTotal: number, taxRateBasisPoints: number): number =>
  Math.round((lineTotal * Math.max(0, taxRateBasisPoints)) / 10_000);

export const buildLineItem = (input: LineItemInput, index: number): InvoiceLineItem => {
  const taxRateBasisPoints = Math.max(0, Math.min(10_000, Math.round(input.taxRateBasisPoints ?? 0)));
  return {
    id: input.id?.trim() || `li_${index + 1}`,
    description: input.description.trim(),
    quantityMilli: Math.max(0, Math.round(input.quantityMilli)),
    unitPriceCents: Math.max(0, Math.round(input.unitPriceCents)),
    taxRateBasisPoints,
    lineTotalCents: lineTotalCents(input.quantityMilli, input.unitPriceCents),
  };
};

export type InvoiceTotals = {
  subtotalCents: number;
  taxCents: number;
  discountCents: number;
  totalCents: number;
};

export const calculateInvoiceTotals = (items: InvoiceLineItem[], discountCents = 0): InvoiceTotals => {
  const subtotalCents = sumCents(items.map((i) => i.lineTotalCents));
  const taxCents = sumCents(items.map((i) => lineTaxCents(i.lineTotalCents, i.taxRateBasisPoints)));
  const discount = Math.max(0, Math.min(subtotalCents + taxCents, Math.round(discountCents)));
  return { subtotalCents, taxCents, discountCents: discount, totalCents: subtotalCents + taxCents - discount };
};

/** Status derived from totals, dates and current paid amount. Pure. */
export const deriveInvoiceStatus = (
  current: InvoiceStatus,
  remainingCents: number,
  totalCents: number,
  dueDate: string,
  asOf: string,
): InvoiceStatus => {
  if (current === 'cancelled' || current === 'draft') return current;
  if (totalCents > 0 && remainingCents <= 0) return 'paid';
  if (totalCents > 0 && remainingCents < totalCents) return 'partially_paid';
  if (dueDate < asOf) return 'overdue';
  return current === 'sent' || current === 'viewed' ? current : 'sent';
};

/**
 * Apply a payment and recompute remaining + status. Payments are validated so
 * an over-payment is rejected by the caller, never silently absorbed.
 */
export const applyInvoicePayment = (
  invoice: Invoice,
  payments: InvoicePayment[],
  asOf: string,
): Pick<Invoice, 'amountPaidCents' | 'remainingCents' | 'status' | 'paidAt'> => {
  const amountPaidCents = sumCents(payments.map((p) => p.amountCents));
  const remainingCents = Math.max(0, invoice.totalCents - amountPaidCents);
  const status = deriveInvoiceStatus(invoice.status, remainingCents, invoice.totalCents, invoice.dueDate, asOf);
  return {
    amountPaidCents,
    remainingCents,
    status,
    paidAt: status === 'paid' ? (payments[payments.length - 1]?.paidOn ?? asOf) : undefined,
  };
};

/** Default due date: issue date + N days. */
export const defaultInvoiceDueDate = (issueDate: string, dueDays: number): string =>
  addDays(issueDate, Math.max(0, Math.round(dueDays)));

/**
 * Sequential invoice number with a configurable prefix. The caller is
 * responsible for the atomic counter; this only formats.
 */
export const formatInvoiceNumber = (prefix: string, sequence: number, padding = 4): string => {
  // `'  '` is truthy, so the fallback must run after trim+upper, not before.
  const safePrefix = String(prefix ?? '').trim().toUpperCase() || 'INV';
  const n = Math.max(1, Math.round(sequence));
  return `${safePrefix}-${String(n).padStart(padding, '0')}`;
};

/** Default currency for a new invoice. */
export const DEFAULT_CURRENCY: Currency = 'EUR';
