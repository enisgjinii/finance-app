import type { Account, Debt, PendingPayment, Transaction } from '@finance/engine';

/**
 * ⚠️ MOCK-ONLY FIXTURES — local UI development.
 * These records are fake and are NEVER reachable when VITE_DATA_SOURCE=sheets.
 * They intentionally mirror the wire shapes so mock mode exercises the same
 * validation pipeline as the real Apps Script transport.
 */

export const mockTransactions: Transaction[] = [
  {
    id: 'mock-t1',
    date: '2026-09-24',
    account: 'Paysera',
    description: 'Mock sample · subscription',
    amount: 20,
    currency: 'EUR',
    type: 'expense',
    category: 'Digital & Subscriptions',
    scope: 'business',
    verified: true,
  },
  {
    id: 'mock-t2',
    date: '2026-09-23',
    account: 'TEB',
    description: 'Mock sample · client payment',
    amount: 850,
    currency: 'EUR',
    type: 'income',
    category: 'Freelance / Client',
    scope: 'business',
    verified: true,
  },
  {
    id: 'mock-t3',
    date: '2026-09-22',
    account: 'Paysera Card',
    description: 'Mock sample · groceries',
    amount: 74.2,
    currency: 'EUR',
    type: 'expense',
    category: 'Food & Restaurants',
    scope: 'personal',
    verified: true,
  },
  {
    id: 'mock-t4',
    date: '2026-09-20',
    account: 'Cash',
    description: 'Mock sample · cash withdrawal',
    amount: 100,
    currency: 'EUR',
    type: 'transfer',
    category: 'Transfer',
    scope: 'personal',
    verified: true,
  },
];

export const mockAccounts: Account[] = [
  { id: 'mock-a1', name: 'Paysera', type: 'Bank', source: 'mock', balanceCents: 15633, currency: 'EUR', includeInTotal: true, status: 'active' },
  { id: 'mock-a2', name: 'Paysera Mastercard', type: 'Card', source: 'mock', balanceCents: 159, currency: 'EUR', includeInTotal: true, status: 'active' },
  { id: 'mock-a3', name: 'TEB', type: 'Bank', source: 'mock', balanceCents: 0, currency: 'EUR', includeInTotal: true, status: 'active' },
  { id: 'mock-a4', name: 'Anita · held for me', type: 'External', source: 'mock', balanceCents: 207184, currency: 'EUR', includeInTotal: false, status: 'external-held' },
];

export const mockPending: PendingPayment[] = [
  { id: 'mock-p1', client: 'Mock Client A', amountCents: 100000, currency: 'EUR', status: 'open', addedAt: '2026-08-22', note: 'Mock data', daysWaiting: 34, priority: 'high' },
  { id: 'mock-p2', client: 'Mock Client B', amountCents: 75000, currency: 'EUR', status: 'open', addedAt: '2026-09-02', note: 'Mock data', daysWaiting: 23, priority: 'normal' },
  { id: 'mock-p3', client: 'Mock Client C', amountCents: 245000, currency: 'USD', status: 'open', addedAt: '2026-08-30', note: 'Mock data', daysWaiting: 26, priority: 'high' },
];

export const mockDebts: Debt[] = [
  { id: 'mock-d1', creditor: 'Mock Creditor', type: 'personal', originalAmountCents: 100000, remainingAmountCents: 37500, interestRate: 0, minimumPaymentCents: 5000, status: 'active', percentagePaid: 62.5, priority: 'medium' },
];

export const LOCAL_ADDITIONS_KEY = 'finance-transactions';

/** Mock-mode-only quick add persisted in localStorage (mirrors the old prototype behaviour). */
export const readLocalAdditions = (): Transaction[] => {
  try {
    const raw = localStorage.getItem(LOCAL_ADDITIONS_KEY);
    return raw ? (JSON.parse(raw) as Transaction[]) : [];
  } catch {
    return [];
  }
};

export const writeLocalAddition = (draft: Omit<Transaction, 'id' | 'verified'>): Transaction => {
  const record: Transaction = { ...draft, id: crypto.randomUUID(), verified: false };
  const next = [record, ...readLocalAdditions()];
  localStorage.setItem(LOCAL_ADDITIONS_KEY, JSON.stringify(next));
  return record;
};
