import type { Account, Client, Debt, Invoice, PendingPayment, RecurringRule, Transaction } from '@finance/engine';

/**
 * ⚠️ MOCK-ONLY FIXTURES — local UI development only.
 * These records are fake and are NEVER reachable when VITE_DATA_SOURCE=sheets.
 * They mirror the wire shapes so mock mode exercises the same validation
 * pipeline as the real gateway transport.
 */

export const MOCK_AS_OF = '2026-09-26';
export const MOCK_MONTH = '2026-09';

export const mockTransactions: Transaction[] = [
  { id: 'mock-t1', date: '2026-09-24', account: 'Paysera', description: 'Mock sample · subscription', amount: 20, currency: 'EUR', type: 'expense', category: 'Digital & Subscriptions', scope: 'business', verified: true, status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t2', date: '2026-09-23', account: 'TEB', description: 'Mock sample · client payment', amount: 850, currency: 'EUR', type: 'income', category: 'Freelance / Client', scope: 'business', verified: true, client: 'Mock Client A', status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t3', date: '2026-09-22', account: 'Paysera Card', description: 'Mock sample · groceries', amount: 74.2, currency: 'EUR', type: 'expense', category: 'Food & Restaurants', scope: 'personal', verified: true, status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t4', date: '2026-09-20', account: 'Cash', description: 'Mock sample · cash withdrawal', amount: 100, currency: 'EUR', type: 'transfer', category: 'Transfer', scope: 'personal', verified: true, status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t5', date: '2026-09-15', account: 'Paysera', description: 'Mock sample · fuel', amount: 58.5, currency: 'EUR', type: 'expense', category: 'Fuel', scope: 'personal', verified: true, status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t6', date: '2026-09-10', account: 'TEB', description: 'Mock sample · refund', amount: 20, currency: 'EUR', type: 'refund', category: 'Refund received', scope: 'personal', verified: true, status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t7', date: '2026-09-05', account: 'PayPal', description: 'Mock sample · usd client', amount: 500, currency: 'USD', type: 'income', category: 'Contracting', scope: 'business', verified: true, client: 'Mock Client C', status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t8', date: '2026-08-28', account: 'Paysera', description: 'Mock sample · august spending', amount: 320, currency: 'EUR', type: 'expense', category: 'Shopping', scope: 'personal', verified: true, status: 'active', syncVersion: 1, source: 'import' },
  { id: 'mock-t9', date: '2026-08-20', account: 'TEB', description: 'Mock sample · august income', amount: 1200, currency: 'EUR', type: 'income', category: 'Freelance / Client', scope: 'business', verified: true, client: 'Mock Client A', status: 'active', syncVersion: 1, source: 'import' },
];

export const mockAccounts: Account[] = [
  { id: 'mock-a1', name: 'Paysera', type: 'Bank', source: 'mock', balanceCents: 15633, currency: 'EUR', includeInTotal: true, status: 'active' },
  { id: 'mock-a2', name: 'Paysera Mastercard', type: 'Card', source: 'mock', balanceCents: 159, currency: 'EUR', includeInTotal: true, status: 'active' },
  { id: 'mock-a3', name: 'TEB', type: 'Bank', source: 'mock', balanceCents: 0, currency: 'EUR', includeInTotal: true, status: 'active' },
  { id: 'mock-a4', name: 'Anita · held for me', type: 'External', source: 'mock', balanceCents: 207184, currency: 'EUR', includeInTotal: false, status: 'external-held' },
  { id: 'mock-a5', name: 'PayPal', type: 'Bank', source: 'mock', balanceCents: 245000, currency: 'USD', includeInTotal: true, status: 'active' },
];

export const mockPending: PendingPayment[] = [
  { id: 'mock-p1', client: 'Mock Client A', amountCents: 100000, currency: 'EUR', status: 'open', addedAt: '2026-08-22', note: 'Mock data', daysWaiting: 34, priority: 'high', dueDate: '2026-10-05', syncVersion: 1, source: 'import' },
  { id: 'mock-p2', client: 'Mock Client B', amountCents: 75000, currency: 'EUR', status: 'open', addedAt: '2026-09-02', note: 'Mock data', daysWaiting: 23, priority: 'normal', dueDate: '2026-09-20', syncVersion: 1, source: 'import' },
  { id: 'mock-p3', client: 'Mock Client C', amountCents: 245000, currency: 'USD', status: 'open', addedAt: '2026-08-30', note: 'Mock data', daysWaiting: 26, priority: 'high', dueDate: '2026-10-15', syncVersion: 1, source: 'import' },
];

export const mockDebts: Debt[] = [
  { id: 'mock-d1', creditor: 'Mock Creditor', type: 'personal', originalAmountCents: 100000, remainingAmountCents: 37500, interestRate: 0, minimumPaymentCents: 5000, status: 'active', percentagePaid: 62.5, priority: 'medium', dueDate: '2026-10-31', syncVersion: 1, source: 'import', payments: [] },
];

export const mockClients: Client[] = [
  { id: 'mock-c1', name: 'Mock Client A', company: 'Mock Holdings', email: 'a@example.com', country: 'Albania', defaultCurrency: 'EUR', createdAt: '2026-01-05', updatedAt: '2026-09-23', syncVersion: 3 },
  { id: 'mock-c2', name: 'Mock Client C', company: 'Mock Overseas LLC', email: 'c@example.com', country: 'United States', defaultCurrency: 'USD', createdAt: '2026-02-11', updatedAt: '2026-09-05', syncVersion: 1 },
];

export const mockInvoices: Invoice[] = [
  {
    id: 'mock-i1',
    invoiceNumber: 'INV-0001',
    status: 'sent',
    clientId: 'mock-c1',
    clientName: 'Mock Client A',
    clientCompany: 'Mock Holdings',
    clientEmail: 'a@example.com',
    currency: 'EUR',
    issueDate: '2026-09-01',
    dueDate: '2026-09-15',
    lineItems: [{ id: 'li_1', description: 'Development work · September', quantityMilli: 1000, unitPriceCents: 85000, taxRateBasisPoints: 0, lineTotalCents: 85000 }],
    subtotalCents: 85000,
    taxCents: 0,
    discountCents: 0,
    totalCents: 85000,
    amountPaidCents: 0,
    remainingCents: 85000,
    createdAt: '2026-09-01T09:00:00.000Z',
    updatedAt: '2026-09-01T09:00:00.000Z',
    source: 'web',
    syncVersion: 1,
  },
  {
    id: 'mock-i2',
    invoiceNumber: 'INV-0002',
    status: 'partially_paid',
    clientId: 'mock-c2',
    clientName: 'Mock Client C',
    clientCompany: 'Mock Overseas LLC',
    clientEmail: 'c@example.com',
    currency: 'USD',
    issueDate: '2026-08-01',
    dueDate: '2026-08-15',
    lineItems: [
      { id: 'li_1', description: 'Consulting', quantityMilli: 2000, unitPriceCents: 20000, taxRateBasisPoints: 0, lineTotalCents: 40000 },
      { id: 'li_2', description: 'Hosting', quantityMilli: 12000, unitPriceCents: 1000, taxRateBasisPoints: 0, lineTotalCents: 12000 },
    ],
    subtotalCents: 52000,
    taxCents: 0,
    discountCents: 2000,
    totalCents: 50000,
    amountPaidCents: 20000,
    remainingCents: 30000,
    createdAt: '2026-08-01T09:00:00.000Z',
    updatedAt: '2026-08-20T09:00:00.000Z',
    source: 'web',
    syncVersion: 4,
    payments: [{ id: 'mock-pay1', amountCents: 20000, paidOn: '2026-08-20', method: 'Bank transfer' }],
  },
];

export const mockRecurring: RecurringRule[] = [
  { id: 'mock-r1', name: 'Mock subscription', amountCents: 1299, currency: 'EUR', frequency: 'monthly', category: 'Subscriptions', account: 'Paysera', scope: 'personal', nextDueDate: '2026-10-05', active: true, autoCreate: false, syncVersion: 1, createdAt: '2026-01-01', updatedAt: '2026-01-01' },
];

export const mockBudget = {
  month: MOCK_MONTH,
  protectedReserveCents: 100000,
  categories: [
    { name: 'Food & Restaurants', limitCents: 18000, spentCents: 7420 },
    { name: 'Shopping', limitCents: 4000, spentCents: 1175 },
    { name: 'Subscriptions', limitCents: 2500, spentCents: 2000 },
  ],
  syncVersion: 1,
  updatedAt: MOCK_AS_OF,
  updatedBy: 'mock',
};

export const mockCarGoal = { currentCents: 109420, targetCents: 2500000, minimumMonthlyCents: 81600 };

export const mockSettings = {
  ownerName: 'Enis Gjini B.I.',
  ownerEmail: 'owner@example.com',
  businessName: 'Mock Studio',
  businessAddress: 'Tirana, Albania',
  businessEmail: 'billing@example.com',
  businessPhone: '+355 00 000 0000',
  businessTaxId: '',
  invoicePrefix: 'INV',
  invoiceNextNumber: 3,
  defaultCurrency: 'EUR' as const,
  defaultInvoiceDueDays: 14,
  defaultTaxRateBasisPoints: 0,
  accountantMonthlyCents: 5000,
  pensionReservePercent: 6,
  taxReservePercent: 10,
  driveReceiptFolderId: '',
  locale: 'en' as const,
  updatedAt: MOCK_AS_OF,
  syncVersion: 1,
};
