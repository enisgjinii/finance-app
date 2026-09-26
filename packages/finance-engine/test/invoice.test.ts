import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyInvoicePayment,
  buildLineItem,
  calculateInvoiceTotals,
  defaultInvoiceDueDate,
  deriveInvoiceStatus,
  formatInvoiceNumber,
  lineTaxCents,
  lineTotalCents,
} from '../src/invoice.ts';
import { isCategoryValidForType, findCategory, categoriesForType } from '../src/categories.ts';
import type { Invoice, InvoicePayment } from '../src/types.ts';

const baseInvoice = (over: Partial<Invoice> = {}): Invoice => ({
  id: 'i',
  invoiceNumber: 'INV-0001',
  status: 'sent',
  clientId: 'c',
  clientName: 'Acme',
  currency: 'EUR',
  issueDate: '2026-09-01',
  dueDate: '2026-10-01',
  lineItems: [],
  subtotalCents: 10000,
  taxCents: 0,
  discountCents: 0,
  totalCents: 10000,
  amountPaidCents: 0,
  remainingCents: 10000,
  createdAt: '2026-09-01',
  updatedAt: '2026-09-01',
  source: 'web',
  syncVersion: 1,
  ...over,
});

/* ─────────────────────────── integer-cent line math ─────────────────────────── */

test('lineTotalCents is exact for fractional quantities (no float drift)', () => {
  assert.equal(lineTotalCents(1000, 3500), 3500); // 1 x 35.00
  assert.equal(lineTotalCents(1500, 3333), 5000); // 1.5 x 33.33 = 49.995 → 50.00
  assert.equal(lineTotalCents(333, 100000), 33300); // 0.333 x 1000.00
  assert.equal(lineTotalCents(3, 1), 0); // 0.003 x 0.01 rounds to 0
  assert.equal(lineTotalCents(-5000, 1000), 0); // negative quantity clamps to zero
});

test('lineTaxCents applies basis points, 100bp = 1%', () => {
  assert.equal(lineTaxCents(10000, 1000), 1000); // 10%
  assert.equal(lineTaxCents(3333, 1950), 650); // 19.5% of 33.33
  assert.equal(lineTaxCents(10000, 0), 0);
  assert.equal(lineTaxCents(10000, -500), 0);
});

test('buildLineItem assigns a stable id and clamps out-of-range input', () => {
  const item = buildLineItem({ description: '  Work  ', quantityMilli: 2000, unitPriceCents: 5000, taxRateBasisPoints: 2000 }, 0);
  assert.equal(item.id, 'li_1');
  assert.equal(item.description, 'Work');
  assert.equal(item.lineTotalCents, 10000);
  assert.equal(lineTaxCents(item.lineTotalCents, item.taxRateBasisPoints), 2000);

  const clamped = buildLineItem({ description: 'x', quantityMilli: -1, unitPriceCents: -1, taxRateBasisPoints: 99999 }, 3);
  assert.equal(clamped.quantityMilli, 0);
  assert.equal(clamped.unitPriceCents, 0);
  assert.equal(clamped.taxRateBasisPoints, 10000);
  assert.equal(clamped.id, 'li_4');
});

/* ─────────────────────────── invoice totals ─────────────────────────── */

test('invoice totals sum line items, per-line tax and a whole-invoice discount', () => {
  const items = [
    buildLineItem({ description: 'Dev', quantityMilli: 2000, unitPriceCents: 5000, taxRateBasisPoints: 2000 }, 0), // 100.00 +20% = 120.00
    buildLineItem({ description: 'Hosting', quantityMilli: 12000, unitPriceCents: 1000 }, 1), // 120.00
  ];
  const totals = calculateInvoiceTotals(items, 2000);
  assert.equal(totals.subtotalCents, 22000);
  assert.equal(totals.taxCents, 2000);
  assert.equal(totals.discountCents, 2000);
  assert.equal(totals.totalCents, 22000);
});

test('tax is charged per line, not on the subtotal — and the difference is intentional', () => {
  // VAT is assessed per line, which is both what tax authorities expect and what
  // makes each line's tax independently explainable to the client. It can differ
  // by a cent or two from taxing the rounded subtotal, and that difference is the
  // correct answer, not a rounding bug.
  const items = [
    buildLineItem({ description: 'a', quantityMilli: 3000, unitPriceCents: 1000, taxRateBasisPoints: 2000 }, 0),
    buildLineItem({ description: 'b', quantityMilli: 1000, unitPriceCents: 333, taxRateBasisPoints: 1900 }, 1),
    buildLineItem({ description: 'c', quantityMilli: 7000, unitPriceCents: 99, taxRateBasisPoints: 2100 }, 2),
  ];
  const totals = calculateInvoiceTotals(items, 0);
  const perLine = items.reduce((sum, item) => sum + lineTaxCents(item.lineTotalCents, item.taxRateBasisPoints), 0);
  const onSubtotal = lineTaxCents(totals.subtotalCents, 2000);

  assert.equal(totals.taxCents, perLine, 'tax must be the sum of the per-line amounts');
  assert.equal(perLine, 809);
  // Pinned so a well-meaning change to tax-on-subtotal fails loudly here.
  assert.equal(onSubtotal, 805);
  assert.notEqual(perLine, onSubtotal, 'if these ever match, this test needs revisiting');
  assert.equal(totals.totalCents, totals.subtotalCents + totals.taxCents);
});

test('line arithmetic is exact in integer cents for fractional quantities', () => {
  // 0.333 of a 1000.00 item is 33300 cents, not 33299.99 rounded by a float.
  assert.equal(lineTotalCents(333, 100_000), 33_300);
  assert.equal(lineTotalCents(100, 300), 30); // 0.1 x 3 is exactly 0.3
  assert.equal(lineTotalCents(2500, 1999), 4998); // 2.5 x 19.99 = 4997.5 -> 4998
  // Degenerate inputs never produce NaN.
  assert.equal(lineTotalCents(0, 1000), 0);
  assert.equal(lineTotalCents(1000, 0), 0);
});

test('invoice discount is clamped to the invoice value and never negative', () => {
  const items = [buildLineItem({ description: 'a', quantityMilli: 1000, unitPriceCents: 1000 }, 0)];
  assert.equal(calculateInvoiceTotals(items, -500).discountCents, 0);
  // A discount larger than the invoice can never make the total negative.
  assert.equal(calculateInvoiceTotals(items, 999999).discountCents, 1000);
  assert.equal(calculateInvoiceTotals(items, 999999).totalCents, 0);
});

test('an empty invoice totals zero', () => {
  assert.deepEqual(calculateInvoiceTotals([], 0), { subtotalCents: 0, taxCents: 0, discountCents: 0, totalCents: 0 });
});

/* ─────────────────────────── status derivation ─────────────────────────── */

test('invoice status derives from remaining, total and due date', () => {
  assert.equal(deriveInvoiceStatus('sent', 0, 10000, '2026-10-01', '2026-09-26'), 'paid');
  assert.equal(deriveInvoiceStatus('sent', 4000, 10000, '2026-10-01', '2026-09-26'), 'partially_paid');
  assert.equal(deriveInvoiceStatus('sent', 10000, 10000, '2026-09-01', '2026-09-26'), 'overdue');
  assert.equal(deriveInvoiceStatus('sent', 10000, 10000, '2026-10-01', '2026-09-26'), 'sent');
  assert.equal(deriveInvoiceStatus('viewed', 10000, 10000, '2026-10-01', '2026-09-26'), 'viewed');
});

test('draft and cancelled invoices never auto-derive a payment status', () => {
  assert.equal(deriveInvoiceStatus('draft', 0, 10000, '2026-10-01', '2026-09-26'), 'draft');
  assert.equal(deriveInvoiceStatus('cancelled', 0, 10000, '2026-10-01', '2026-09-26'), 'cancelled');
});

test('a zero-total invoice is not treated as paid', () => {
  assert.equal(deriveInvoiceStatus('sent', 0, 0, '2026-10-01', '2026-09-26'), 'sent');
});

test('applyInvoicePayment recomputes paid, remaining, status and paidAt', () => {
  const payments: InvoicePayment[] = [{ id: 'p1', amountCents: 4000, paidOn: '2026-09-20' }];
  const partial = applyInvoicePayment(baseInvoice(), payments, '2026-09-26');
  assert.equal(partial.amountPaidCents, 4000);
  assert.equal(partial.remainingCents, 6000);
  assert.equal(partial.status, 'partially_paid');
  assert.equal(partial.paidAt, undefined);

  const full = applyInvoicePayment(baseInvoice(), [...payments, { id: 'p2', amountCents: 6000, paidOn: '2026-09-25' }], '2026-09-26');
  assert.equal(full.remainingCents, 0);
  assert.equal(full.status, 'paid');
  assert.equal(full.paidAt, '2026-09-25');
});

/* ─────────────────────────── numbering / dates ─────────────────────────── */

test('invoice numbers use an uppercase prefix and zero padding', () => {
  assert.equal(formatInvoiceNumber('inv', 7), 'INV-0007');
  assert.equal(formatInvoiceNumber('  ', 1), 'INV-0001');
  assert.equal(formatInvoiceNumber('QT', 1234), 'QT-1234');
  assert.equal(formatInvoiceNumber('x', 0), 'X-0001');
});

test('default due date is issue date + due days, never negative', () => {
  assert.equal(defaultInvoiceDueDate('2026-09-26', 14), '2026-10-10');
  assert.equal(defaultInvoiceDueDate('2026-09-26', 0), '2026-09-26');
  assert.equal(defaultInvoiceDueDate('2026-09-26', -5), '2026-09-26');
});

/* ─────────────────────────── category configuration ─────────────────────────── */

test('category vocabulary is centralized and typed per transaction type', () => {
  assert.equal(findCategory('food & restaurants')?.name, 'Food & Restaurants');
  assert.equal(findCategory('  Freelance / Client ')?.name, 'Freelance / Client');
  assert.equal(findCategory('nope'), undefined);
  assert.ok(categoriesForType('income').every((c) => c.type === 'income' || c.type === 'refund'));
  assert.ok(categoriesForType('expense').every((c) => c.type === 'expense'));
});

test('a known category is rejected when it cannot belong to the type', () => {
  assert.equal(isCategoryValidForType('Salary', 'income'), true);
  assert.equal(isCategoryValidForType('Salary', 'expense'), false);
  assert.equal(isCategoryValidForType('Food & Restaurants', 'expense'), true);
  assert.equal(isCategoryValidForType('Food & Restaurants', 'income'), false);
  assert.equal(isCategoryValidForType('Freelance / Client', 'refund'), false);
  assert.equal(isCategoryValidForType('Refund received', 'refund'), true);
  // transfers and exchanges are not categorised
  assert.equal(isCategoryValidForType('Anything', 'transfer'), true);
  // unknown custom categories are allowed
  assert.equal(isCategoryValidForType('My custom thing', 'expense'), true);
});
