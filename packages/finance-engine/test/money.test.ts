import test from 'node:test';
import assert from 'node:assert/strict';
import { toCents, fromCents, sumCents, formatCents } from '../src/money.ts';

test('toCents rounds float amounts to safe integer cents', () => {
  assert.equal(toCents(2469.2), 246920);
  assert.equal(toCents(0.1 + 0.2), 30); // classic float drift case
  assert.equal(toCents(-58.5), -5850);
});

test('fromCents inverts toCents for display', () => {
  assert.equal(fromCents(246920), 2469.2);
  assert.equal(fromCents(109420), 1094.2);
});

test('sumCents accumulates without drift', () => {
  assert.equal(sumCents([10, 20, 5]), 35);
  assert.equal(sumCents(Array(1000).fill(1)), 1000);
  assert.equal(sumCents([62657, -1000]), 61657);
});

test('formatCents renders currency', () => {
  assert.equal(formatCents(246920, 'EUR'), '€2,469.20');
  assert.equal(formatCents(175000, 'EUR'), '€1,750.00');
  assert.equal(formatCents(245000, 'USD'), 'US$2,450.00');
});
