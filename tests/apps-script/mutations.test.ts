import test from 'node:test';
import assert from 'node:assert/strict';
import { createHarness, FakeSheet, type AppsScriptHarness } from './harness.ts';

/**
 * End-to-end tests for the REAL Code.gs mutation path, driven through the
 * actual doPost router against an in-memory Sheets fake.
 */

const legacySheets = (): FakeSheet[] => [
  FakeSheet.fromRows('Transaksionet', [
    ['Data', 'Llogaria', 'Përshkrimi', 'Shuma', 'Kategoria manuale (Cash)', 'Tipi', 'Kategoria', 'Në shpenzime?', 'Viti', 'Muaji', 'Verifikim'],
    [],
    ['2026-09-24', 'Paysera', 'Subscription', -20, '', 'Shpenzime', 'Subscriptions', '', 2026, 9, ''],
    ['2026-09-23', 'TEB', 'Client payment', 850, '', 'Hyrje', 'Freelance / Client', '', 2026, 9, ''],
    ['2026-08-20', 'Paysera', 'August spending', -320, '', 'Shpenzime', 'Shopping', '', 2026, 8, ''],
  ]),
  FakeSheet.fromRows('Llogaritë v2', [
    ['Llogaria', 'Tipi', 'Burimi', 'Gjendja', 'Në total?', 'Statusi', 'Shënim'],
    [],
    ['Paysera', 'Bank', 'sheet', 156.33, 'PO', 'active', ''],
    ['PayPal', 'Bank', 'sheet', '$2,450.00', 'PO', 'active', ''],
    ['Held for me', 'External', 'sheet', 207.18, 'JO', 'external', ''],
  ]),
  FakeSheet.fromRows('Në pritje', [
    ['Klienti', 'Shuma', 'Valuta', 'Statusi', 'Shtuar më', 'Shënim', 'Ditë pritje', 'Prioriteti'],
    [],
    [],
    ['Legacy Client', 750, 'EUR', 'Hapur', '2026-09-02', '', 23, 'normal'],
  ]),
  FakeSheet.fromRows('Borxhet', [
    ['Kredituesi', 'Lloji', 'Shuma fillestare', 'Mbetja', 'Interesi %', 'Min / muaj', 'Afati', 'Statusi', 'Paguar %', 'Prioriteti'],
    [],
    [],
    [],
    [],
    ['Legacy Bank', 'personal', 100, 37.5, 0, 5, '2026-10-31', 'Aktiv', 62.5, 'normal'],
  ]),
  // Mirrors the real Buxheti grid cell for cell, because the code reads it by
  // verified coordinates: category labels in column E with the editable limit
  // in F and the formula-driven spend in G; 6-month average row 6; 2026 totals
  // rows 12-13; car-goal target row 17; protected reserve row 18; car-goal
  // current row 19; minimum monthly contribution row 21.
  FakeSheet.fromRows(
    'Buxheti',
    [
      ['Buxheti', '', '', '', 'Kategoria', 'Limiti', 'Shpenzuar', ''],
      ['', '', '', '', 'Food & Restaurants', 180, 74.2, ''],
      ['', '', '', '', 'Shopping', 40, 11.75, ''],
      ['', '', '', '', 'Subscriptions', 25, 20, ''],
      ['', '', '', '', '', '', '', ''],
      ['', 1740.98, '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', 14569.44, '', '', '', '', '', ''],
      ['', 14069.44, '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', 25000, '', '', '', '', '', ''],
      ['', 1000, '', '', '', '', '', ''],
      ['', 1094.2, '', '', '', '', '', ''],
      ['', '', '', '', '', '', '', ''],
      ['', 816, '', '', '', '', '', ''],
    ],
    'al',
  )
];

const ready = (): AppsScriptHarness => {
  const h = createHarness({ sheets: legacySheets() });
  const setup = h.post({ action: 'setupWorkbook' });
  assert.equal(setup.ok, true, 'setupWorkbook must succeed');
  return h;
};

const createTx = (h: AppsScriptHarness, body: Record<string, unknown>) =>
  h.post({ action: 'createTransaction', actor: 'owner', source: 'web', requestId: 'req-1', body });

const entityOf = (response: Record<string, unknown>): Record<string, unknown> => response.entity as Record<string, unknown>;

/* ─────────────────────────── transactions ─────────────────────────── */

test('a created transaction is stored, sanitized, versioned and audited', () => {
  const h = ready();
  const response = createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: '=IMPORTXML("x")', account: 'Cash', category: 'Food & Restaurants' });
  assert.equal(response.ok, true, JSON.stringify(response));
  const tx = entityOf(response);
  assert.equal(tx.amount, 35);
  assert.equal(tx.currency, 'EUR');
  assert.equal(tx.status, 'active');
  assert.equal(tx.syncVersion, 1);
  assert.equal(tx.source, 'web');
  assert.equal(tx.verified, true);

  // The dangerous description is neutralized in the cell, not just on the wire.
  const stored = String(tx.description);
  const sheet = h.spreadsheet.getSheetByName('Finance Tx v1');
  assert.ok(sheet);
  const descriptionCell = sheet.getValue(2, 4);
  assert.equal(String(descriptionCell).charAt(0), "'", 'the stored cell must start with an apostrophe');
  assert.match(String(descriptionCell), /IMPORTXML/);

  const audit = h.post({ action: 'getAuditLog', params: { limit: '20' } });
  const entries = (audit.data as { items: { action: string; entityId: string; newSyncVersion?: number }[] }).items;
  assert.ok(entries.some((e) => e.action === 'create' && e.entityId === tx.id && e.newSyncVersion === 1));
  assert.ok(entries.some((e) => e.action === 'create_sheet'));
});

test('a transaction appears in the merged legacy + app read model', () => {
  const h = ready();
  createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Dinner', account: 'Cash', category: 'Food' });
  const page = h.post({ action: 'getTransactions', params: { page: '1', pageSize: '50' } });
  const data = page.data as { items: { id: string; legacy?: boolean }[]; total: number };
  assert.equal(data.total, 4, '3 legacy rows + 1 app row');
  assert.equal(data.items.filter((t) => t.legacy).length, 3);
  assert.equal(data.items.filter((t) => !t.legacy).length, 1);
  // Newest first, deterministic.
  assert.equal(data.items[0].date, '2026-09-26');
});

test('invalid transactions are rejected before any row is written', () => {
  const h = ready();
  const cases: [string, Record<string, unknown>, string][] = [
    ['zero amount', { type: 'expense', amountCents: 0, date: '2026-09-26', description: 'x', account: 'Cash' }, 'validation_failed'],
    ['negative amount', { type: 'expense', amountCents: -100, date: '2026-09-26', description: 'x', account: 'Cash' }],
    ['bad date', { type: 'expense', amountCents: 100, date: '2026-02-30', description: 'x', account: 'Cash' }],
    ['missing description', { type: 'expense', amountCents: 100, date: '2026-09-26', description: '  ', account: 'Cash' }],
    ['unknown type', { type: 'donation', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' }],
    ['transfer without destination', { type: 'transfer', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' }],
    ['transfer to itself', { type: 'transfer', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', destinationAccount: 'cash' }],
    ['exchange without rate', { type: 'currencyExchange', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', destinationAccount: 'PayPal', destinationAmountCents: 108, destinationCurrency: 'USD' }],
    ['exchange to same currency', { type: 'currencyExchange', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', destinationAccount: 'PayPal', destinationAmountCents: 108, destinationCurrency: 'EUR', appliedRate: 1.08 }],
    ['attachment too large', { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', attachment: { fileId: 'f', fileName: 'a.pdf', mimeType: 'application/pdf', size: 99_000_000 } }, 'upload_too_large'],
    ['attachment bad type', { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', attachment: { fileId: 'f', fileName: 'a.exe', mimeType: 'application/x-msdownload', size: 10 } }, 'unsupported_file_type'],
  ];
  for (const entry of cases) {
    const [label, body, expected = 'validation_failed'] = entry;
    const response = createTx(h, body);
    assert.equal(response.ok, false, label);
    assert.equal((response.error as { code: string }).code, expected, label);
  }
  const page = h.post({ action: 'getTransactions', params: { pageSize: '50' } });
  assert.equal((page.data as { total: number }).total, 3, 'no partial row was written');
});

test('a currency exchange stores the real rate and received amount', () => {
  const h = ready();
  const response = createTx(h, {
    type: 'currencyExchange',
    amountCents: 10000,
    currency: 'EUR',
    date: '2026-09-26',
    description: 'EUR to USD',
    account: 'TEB',
    destinationAccount: 'PayPal',
    destinationAmountCents: 10800,
    destinationCurrency: 'USD',
    appliedRate: 1.08,
  });
  assert.equal(response.ok, true, JSON.stringify(response));
  const tx = entityOf(response);
  assert.equal(tx.destinationAmount, 108);
  assert.equal(tx.destinationCurrency, 'USD');
  assert.equal(tx.appliedRate, 1.08);
  assert.equal(tx.type, 'currencyExchange');
});

/* ─────────────────────────── idempotency ─────────────────────────── */

test('a repeated idempotency key replays instead of creating a second row', () => {
  const h = ready();
  const body = { type: 'expense', amountCents: 1000, date: '2026-09-26', description: 'Idem', account: 'Cash', category: 'Food', idempotencyKey: 'idem-2026-09-26-0001' };
  const first = h.post({ action: 'createTransaction', body });
  const second = h.post({ action: 'createTransaction', body });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(second.replayed, true);
  assert.equal(entityOf(second).id, entityOf(first).id);
  const page = h.post({ action: 'getTransactions', params: { search: 'Idem' } });
  assert.equal((page.data as { total: number }).total, 1);
});

test('reusing an idempotency key for a different action is rejected', () => {
  const h = ready();
  h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 1000, date: '2026-09-26', description: 'A', account: 'Cash', idempotencyKey: 'shared-key-00001' } });
  const other = h.post({ action: 'createPendingPayment', body: { client: 'X', amountCents: 1000, addedAt: '2026-09-26', idempotencyKey: 'shared-key-00001' } });
  assert.equal(other.ok, false);
  assert.equal((other.error as { code: string }).code, 'duplicate_request');
});

test('a malformed idempotency key is rejected', () => {
  const h = ready();
  const response = h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash', idempotencyKey: 'bad key with spaces' } });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'validation_failed');
});

/* ─────────────────────────── optimistic concurrency ─────────────────────────── */

test('a stale version is refused and the newer value survives', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 5000, date: '2026-09-26', description: 'Versioned', account: 'Cash' }));
  const first = h.post({ action: 'updateTransaction', body: { id: created.id, amountCents: 6000, expectedSyncVersion: 1 } });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(entityOf(first).syncVersion, 2);
  assert.equal(entityOf(first).amount, 60);

  const stale = h.post({ action: 'updateTransaction', body: { id: created.id, amountCents: 9999, expectedSyncVersion: 1 } });
  assert.equal(stale.ok, false);
  assert.equal((stale.error as { code: string }).code, 'version_conflict');

  const reread = h.post({ action: 'getTransactions', params: { id: created.id } }).data as { items: Record<string, unknown>[] };
  const current = reread.items[0];
  assert.equal(current.amount, 60, 'the stale write must not have been applied');
  assert.equal(current.syncVersion, 2);
});

test('voiding keeps the row, removes it from totals and is auditable', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 9000, date: '2026-09-26', description: 'Void me', account: 'Cash', category: 'Food' }));
  const before = h.post({ action: 'getDashboard' }).data as { monthlySpending: { EUR?: number } };

  const voided = h.post({ action: 'voidTransaction', body: { id: created.id, reason: 'duplicate entry', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(voided.ok, true, JSON.stringify(voided));
  assert.equal(entityOf(voided).status, 'void');
  assert.equal(entityOf(voided).syncVersion, 2);

  const after = h.post({ action: 'getDashboard' }).data as { monthlySpending: { EUR?: number } };
  assert.ok((after.monthlySpending.EUR ?? 0) < (before.monthlySpending.EUR ?? 0), 'a voided row leaves the totals');

  const page = h.post({ action: 'getTransactions', params: { search: 'Void me' } });
  assert.equal((page.data as { total: number }).total, 1, 'the record is retained, never deleted');

  const audit = h.post({ action: 'getAuditLog', params: { limit: '50' } });
  const entries = (audit.data as { items: { action: string; summary?: string }[] }).items;
  assert.ok(entries.some((e) => e.action === 'void' && e.summary === 'duplicate entry'));
});

test('a voided transaction cannot be edited, and voiding twice is a no-op', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'Frozen', account: 'Cash' }));
  const voidedOnce = h.post({ action: 'voidTransaction', body: { id: created.id, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(voidedOnce.ok, true, JSON.stringify(voidedOnce));
  const edit = h.post({ action: 'updateTransaction', body: { id: created.id, amountCents: 200, expectedSyncVersion: Number(entityOf(voidedOnce).syncVersion) } });
  assert.equal(edit.ok, false);
  assert.equal((edit.error as { code: string }).code, 'validation_failed');
  const again = h.post({ action: 'voidTransaction', body: { id: created.id, expectedSyncVersion: Number(entityOf(voidedOnce).syncVersion) } });
  assert.equal(again.ok, true);
  assert.equal(entityOf(again).syncVersion, 2, 'a repeated void does not bump the version again');
});

/* ─────────────────────────── pending ─────────────────────────── */

test('mark-paid creates exactly one linked income transaction, ever', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createPendingPayment', body: { client: 'Acme Ltd', amountCents: 175000, addedAt: '2026-09-26', dueDate: '2026-10-10' } }));
  const paid = h.post({ action: 'markPendingPaid', body: { id: created.id, createTransaction: true, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(paid.ok, true, JSON.stringify(paid));
  const payload = paid.entity as { entity: Record<string, unknown>; transaction: Record<string, unknown> | null };
  assert.equal(payload.entity.status, 'paid');
  assert.ok(payload.transaction);
  assert.equal(payload.transaction.amount, 1750);
  assert.equal(payload.transaction.type, 'income');
  assert.equal(payload.transaction.client, 'Acme Ltd');

  const replay = h.post({ action: 'markPendingPaid', body: { id: created.id, createTransaction: true, expectedSyncVersion: Number(payload.entity.syncVersion) } });
  assert.equal(replay.ok, true, JSON.stringify(replay));
  const replayPayload = replay.entity as { transaction: Record<string, unknown> | null };
  assert.equal(replayPayload.transaction?.id, payload.transaction.id, 'no second transaction');

  const search = h.post({ action: 'getTransactions', params: { search: 'Acme Ltd' } });
  assert.equal((search.data as { total: number }).total, 1);
});

test('mark-paid can settle without touching the ledger', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createPendingPayment', body: { client: 'No Ledger', amountCents: 10000, addedAt: '2026-09-26' } }));
  const paid = h.post({ action: 'markPendingPaid', body: { id: created.id, createTransaction: false, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(paid.ok, true);
  assert.equal((paid.entity as { transaction: unknown }).transaction, null);
  const search = h.post({ action: 'getTransactions', params: { search: 'No Ledger' } });
  assert.equal((search.data as { total: number }).total, 0);
});

test('a cancelled pending payment cannot be settled', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createPendingPayment', body: { client: 'Cancelled Co', amountCents: 10000, addedAt: '2026-09-26' } }));
  const cancelled = h.post({ action: 'cancelPendingPayment', body: { id: created.id, reason: 'client went away', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled));
  const paid = h.post({ action: 'markPendingPaid', body: { id: created.id, expectedSyncVersion: Number(entityOf(cancelled).syncVersion) } });
  assert.equal(paid.ok, false);
  assert.equal((paid.error as { code: string }).code, 'validation_failed');
});

test('legacy pending rows stay readable but not editable', () => {
  const h = ready();
  const list = h.post({ action: 'getPendingPayments' }).data as { items: { id: string; client: string; legacy?: boolean; amountCents: number }[] };
  const legacy = list.items.find((p) => p.client === 'Legacy Client');
  assert.ok(legacy);
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.amountCents, 75000);
  const edit = h.post({ action: 'updatePendingPayment', body: { id: legacy.id, client: 'hacked' } });
  assert.equal(edit.ok, false);
  assert.equal((edit.error as { code: string }).code, 'not_found');
});

/* ─────────────────────────── debts ─────────────────────────── */

test('a debt payment reduces the balance and preserves the payment history', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createDebt', body: { creditor: 'New Bank', originalAmountCents: 100000, minimumPaymentCents: 5000, type: 'personal' } }));
  assert.equal(created.remainingAmountCents, 100000);
  assert.equal(created.percentagePaid, 0);

  const paid = h.post({ action: 'recordDebtPayment', body: { id: created.id, amountCents: 25000, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(paid.ok, true, JSON.stringify(paid));
  const debt = (paid.entity as { entity: Record<string, unknown> }).entity;
  assert.equal(debt.remainingAmountCents, 75000);
  assert.equal(debt.percentagePaid, 25);
  assert.equal((debt.payments as unknown[]).length, 1);
  assert.equal((paid.entity as { transaction: unknown }).transaction, null);
});

test('an over-payment is refused and a debt closes only when settled', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createDebt', body: { creditor: 'Strict Bank', originalAmountCents: 10000, type: 'personal' } }));
  const over = h.post({ action: 'recordDebtPayment', body: { id: created.id, amountCents: 20000, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(over.ok, false);
  assert.equal((over.error as { code: string }).code, 'validation_failed');
  assert.equal(h.post({ action: 'closeDebt', body: { id: created.id, expectedSyncVersion: Number(created.syncVersion) } }).ok, false);
  const finalPayment = h.post({ action: 'recordDebtPayment', body: { id: created.id, amountCents: 10000, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(finalPayment.ok, true, JSON.stringify(finalPayment));
  const settledVersion = Number((finalPayment.entity as { entity: { syncVersion: number } }).entity.syncVersion);
  const closed = h.post({ action: 'closeDebt', body: { id: created.id, expectedSyncVersion: settledVersion } });
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(entityOf(closed).status, 'closed');
  // The final payment already closed it, so close() adds no version bump.
  assert.equal(entityOf(closed).syncVersion, 2);
  assert.equal(entityOf(h.post({ action: 'closeDebt', body: { id: created.id, expectedSyncVersion: settledVersion } })).syncVersion, 2);
});

test('a debt payment can create a linked expense transaction when asked', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createDebt', body: { creditor: 'Linked Bank', originalAmountCents: 50000, type: 'personal' } }));
  const paid = h.post({ action: 'recordDebtPayment', body: { id: created.id, amountCents: 10000, createTransaction: true, account: 'Cash', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(paid.ok, true, JSON.stringify(paid));
  const transaction = (paid.entity as { transaction: Record<string, unknown> | null }).transaction;
  assert.ok(transaction);
  assert.equal(transaction.type, 'expense');
  assert.equal(transaction.amount, 100);
  const debt = (paid.entity as { entity: { payments: { linkedTransactionId?: string }[] } }).entity;
  assert.equal(debt.payments[0].linkedTransactionId, transaction.id);
});

/* ─────────────────────────── budget / car goal ─────────────────────────── */

test('a budget limit is written to the verified value cell and the formula column is untouched', () => {
  const h = ready();
  const before = h.post({ action: 'getBudget' }).data as { syncVersion: number; categories: { name: string; limitCents: number; spentCents: number }[] };
  const spentBefore = before.categories.find((c) => c.name === 'Shopping')?.spentCents;

  const response = h.post({ action: 'updateBudget', body: { categoryLimits: { Shopping: 30000 }, expectedSyncVersion: Number(before.syncVersion) } });
  assert.equal(response.ok, true, JSON.stringify(response));
  const after = h.post({ action: 'getBudget' }).data as { categories: { name: string; limitCents: number; spentCents: number }[]; protectedReserveCents: number };
  assert.equal(after.categories.find((c) => c.name === 'Shopping')?.limitCents, 30000);
  assert.equal(after.categories.find((c) => c.name === 'Food & Restaurants')?.limitCents, before.categories.find((c) => c.name === 'Food & Restaurants')?.limitCents);
  assert.equal(after.categories.find((c) => c.name === 'Shopping')?.spentCents, spentBefore, 'the formula-driven spent column is never written');
  assert.equal(after.protectedReserveCents, before.categories.length ? 100000 : 0);

  const sheet = h.spreadsheet.getSheetByName('Buxheti');
  assert.ok(sheet);
  assert.equal(sheet.getValue(3, 6), 300, 'column F holds the limit');
  assert.equal(sheet.getValue(3, 7), 11.75, 'column G still holds the untouched value');
});

test('an unknown budget category fails as sheet_mismatch and changes nothing', () => {
  const h = ready();
  const response = h.post({ action: 'updateBudget', body: { categoryLimits: { Nonexistent: 1000 }, expectedSyncVersion: 1 } });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'sheet_mismatch');
  const sheet = h.spreadsheet.getSheetByName('Buxheti');
  assert.ok(sheet);
  assert.equal(sheet.getValue(2, 6), 180, 'the first category limit is unchanged');
});

test('the car goal writes only the two verified cells', () => {
  const h = ready();
  const response = h.post({ action: 'updateCarGoal', body: { targetCents: 3000000, minimumMonthlyCents: 100000, expectedSyncVersion: 1 } });
  assert.equal(response.ok, true, JSON.stringify(response));
  const goal = h.post({ action: 'getCarGoal' }).data as { targetCents: number; minimumMonthlyCents: number; currentCents: number };
  assert.equal(goal.targetCents, 3000000);
  assert.equal(goal.minimumMonthlyCents, 100000);
  assert.equal(goal.currentCents, 109420, 'the derived current value is untouched');
});

/* ─────────────────────────── accounts stay read-only ─────────────────────────── */

test('account creation is locked: the derived sheet is never written', () => {
  const h = ready();
  const accounts = h.post({ action: 'getAccounts' }).data as { items: { name: string; includeInTotal: boolean }[] };
  assert.equal(accounts.items.length, 3);
  assert.equal(accounts.items.filter((a) => a.includeInTotal).length, 2);
  // There is deliberately no account write action in the allowlist.
  const attempt = h.post({ action: 'createAccount', body: { name: 'New', currency: 'EUR' } });
  assert.equal(attempt.ok, false);
  assert.equal((attempt.error as { code: string }).code, 'invalid_action');
  const sheet = h.spreadsheet.getSheetByName('Llogaritë v2');
  assert.ok(sheet);
  assert.equal(sheet.getLastRow(), 5, 'no row was appended');
});

/* ─────────────────────────── invoices ─────────────────────────── */

test('an invoice is numbered sequentially with exact cents and linked client', () => {
  const h = ready();
  const response = h.post({
    action: 'createInvoice',
    body: {
      clientName: 'Acme Ltd',
      clientCompany: 'Acme Holdings',
      currency: 'EUR',
      lineItems: [
        { description: 'Development', quantityMilli: 2000, unitPriceCents: 50000, taxRateBasisPoints: 2000 },
        { description: 'Hosting', quantityMilli: 12000, unitPriceCents: 1000 },
      ],
      discountCents: 2000,
    },
  });
  assert.equal(response.ok, true, JSON.stringify(response));
  const invoice = entityOf(response);
  assert.equal(invoice.invoiceNumber, 'INV-0001');
  assert.equal(invoice.subtotalCents, 112000);
  assert.equal(invoice.taxCents, 20000);
  assert.equal(invoice.discountCents, 2000);
  assert.equal(invoice.totalCents, 130000);
  assert.equal(invoice.remainingCents, 130000);
  assert.equal(invoice.status, 'draft');
  assert.ok(String(invoice.clientId).startsWith('client_'), 'a one-off client is still given a stable id');
  assert.equal((invoice.lineItems as unknown[]).length, 2);

  const second = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Beta', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }] } }));
  assert.equal(second.invoiceNumber, 'INV-0002', 'the counter advanced');
});

test('invoice payments track remaining and link exactly one income transaction on settlement', () => {
  const h = ready();
  const invoice = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Payable Ltd', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 100000 }], status: 'sent' } }));
  const partial = h.post({ action: 'recordInvoicePayment', body: { id: invoice.id, amountCents: 40000, expectedSyncVersion: Number(invoice.syncVersion) } });
  assert.equal(partial.ok, true, JSON.stringify(partial));
  const partialInvoice = (partial.entity as { entity: Record<string, unknown> }).entity;
  assert.equal(partialInvoice.status, 'partially_paid');
  assert.equal(partialInvoice.remainingCents, 60000);
  assert.equal((partial.entity as { transaction: unknown }).transaction, null);

  const settled = h.post({ action: 'recordInvoicePayment', body: { id: invoice.id, amountCents: 60000, expectedSyncVersion: Number(partialInvoice.syncVersion) } });
  const settledInvoice = (settled.entity as { entity: Record<string, unknown> }).entity;
  assert.equal(settledInvoice.status, 'paid');
  assert.equal(settledInvoice.remainingCents, 0);
  const transaction = (settled.entity as { transaction: Record<string, unknown> | null }).transaction;
  assert.ok(transaction);
  assert.equal(transaction.amount, 1000, 'the linked income is the full invoice total');
  assert.equal(transaction.type, 'income');
  assert.equal(settledInvoice.linkedTransactionId, transaction.id);

  // A further payment is an over-payment, not a second income row.
  const over = h.post({ action: 'recordInvoicePayment', body: { id: invoice.id, amountCents: 1, expectedSyncVersion: Number(settledInvoice.syncVersion) } });
  assert.equal(over.ok, false);
  const search = h.post({ action: 'getTransactions', params: { search: 'INV-0001' } });
  assert.equal((search.data as { total: number }).total, 1);
});

test('invoice lifecycle rules are enforced server-side', () => {
  const h = ready();
  const draft = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Draft Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }] } }));
  const payDraft = h.post({ action: 'recordInvoicePayment', body: { id: draft.id, amountCents: 1000, expectedSyncVersion: Number(draft.syncVersion) } });
  assert.equal(payDraft.ok, false);
  assert.match((payDraft.error as { message: string }).message, /Send the invoice/);

  const sent = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Cancel Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 50000 }], status: 'sent' } }));
  const sentPayment = h.post({ action: 'recordInvoicePayment', body: { id: sent.id, amountCents: 10000, expectedSyncVersion: Number(sent.syncVersion) } });
  assert.equal(sentPayment.ok, true, JSON.stringify(sentPayment));
  const cancel = h.post({ action: 'cancelInvoice', body: { id: sent.id, expectedSyncVersion: Number((sentPayment.entity as { entity: { syncVersion: number } }).entity.syncVersion) } });
  assert.equal(cancel.ok, false);
  assert.match((cancel.error as { message: string }).message, /recorded payments/);

  const paid = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Locked Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 50000 }], status: 'sent' } }));
  const paidSettle = h.post({ action: 'recordInvoicePayment', body: { id: paid.id, amountCents: 50000, expectedSyncVersion: Number(paid.syncVersion) } });
  assert.equal(paidSettle.ok, true, JSON.stringify(paidSettle));
  const edit = h.post({ action: 'updateInvoice', body: { id: paid.id, notes: 'x', expectedSyncVersion: Number((paidSettle.entity as { entity: { syncVersion: number } }).entity.syncVersion) } });
  assert.equal(edit.ok, false);
  assert.match((edit.error as { message: string }).message, /paid invoice cannot be edited/);
});

test('an invoice cannot be edited below the amount already paid', () => {
  const h = ready();
  const invoice = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Guard Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 100000 }], status: 'sent' } }));
  const guardPayment = h.post({ action: 'recordInvoicePayment', body: { id: invoice.id, amountCents: 80000, expectedSyncVersion: Number(invoice.syncVersion) } });
  assert.equal(guardPayment.ok, true, JSON.stringify(guardPayment));
  const response = h.post({ action: 'updateInvoice', body: { id: invoice.id, lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }], expectedSyncVersion: Number((guardPayment.entity as { entity: { syncVersion: number } }).entity.syncVersion) } });
  assert.equal(response.ok, false);
  assert.match((response.error as { message: string }).message, /below the amount already paid/);
});

test('duplicating an invoice yields a fresh draft with a new number', () => {
  const h = ready();
  const original = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Repeat Ltd', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 30000 }], status: 'sent' } }));
  const copy = entityOf(h.post({ action: 'duplicateInvoice', body: { id: original.id } }));
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.invoiceNumber, 'INV-0002');
  assert.equal(copy.status, 'draft');
  assert.equal(copy.amountPaidCents, 0);
  assert.equal((copy.lineItems as unknown[]).length, 1);
});

test('an invoice needs at least one valid line item', () => {
  const h = ready();
  assert.equal(h.post({ action: 'createInvoice', body: { clientName: 'X', lineItems: [] } }).ok, false);
  assert.equal(h.post({ action: 'createInvoice', body: { clientName: 'X', lineItems: [{ description: 'a', quantityMilli: 0, unitPriceCents: 100 }] } }).ok, false);
  assert.equal(h.post({ action: 'createInvoice', body: { clientName: '', lineItems: [{ description: 'a', quantityMilli: 1000, unitPriceCents: 100 }] } }).ok, false);
});

/* ─────────────────────────── settings / clients / recurring ─────────────────────────── */

test('settings round-trip and the invoice counter is shared', () => {
  const h = ready();
  const update = h.post({
    action: 'updateSettings',
    body: { businessName: 'Gjini Studio', invoicePrefix: 'gj', businessEmail: 'billing@example.com', defaultInvoiceDueDays: 21, defaultTaxRateBasisPoints: 1600, expectedSyncVersion: 1 },
  });
  assert.equal(update.ok, true, JSON.stringify(update));
  const settings = h.post({ action: 'getSettings' }).data as Record<string, unknown>;
  assert.equal(settings.businessName, 'Gjini Studio');
  assert.equal(settings.invoicePrefix, 'gj');
  assert.equal(settings.defaultInvoiceDueDays, 21);

  const invoice = entityOf(h.post({ action: 'createInvoice', body: { clientName: 'Prefix Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 1000 }] } }));
  assert.equal(invoice.invoiceNumber, 'GJ-0001');

  // A second settings update must not clobber unrelated keys.
  h.post({ action: 'updateSettings', body: { businessPhone: '+355 00', expectedSyncVersion: 2 } });
  const after = h.post({ action: 'getSettings' }).data as Record<string, unknown>;
  assert.equal(after.businessName, 'Gjini Studio');
  assert.equal(after.businessPhone, '+355 00');
});

test('a settings key carrying a formula prefix is stored inert', () => {
  const h = ready();
  h.post({ action: 'updateSettings', body: { businessName: '=IMPORTXML("x")', expectedSyncVersion: 1 } });
  const sheet = h.spreadsheet.getSheetByName('Finance Settings v1');
  assert.ok(sheet);
  let found = '';
  sheet.cells.forEach((_value, key) => {
    const [row] = key.split(',').map(Number);
    if (row > 1 && sheet.getValue(row, 1) === 'businessName') found = String(sheet.getValue(row, 2));
  });
  assert.equal(found.charAt(0), "'");
});

test('clients can be created, versioned and edited', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createClient', body: { name: 'New Client', email: 'new@example.com', defaultCurrency: 'USD' } }));
  assert.equal(created.syncVersion, 1);
  assert.equal(created.defaultCurrency, 'USD');
  const updated = h.post({ action: 'updateClient', body: { id: created.id, company: 'New Co', expectedSyncVersion: 1 } });
  assert.equal(entityOf(updated).syncVersion, 2);
  const stale = h.post({ action: 'updateClient', body: { id: created.id, company: 'Stale Co', expectedSyncVersion: 1 } });
  assert.equal((stale.error as { code: string }).code, 'version_conflict');
  const list = h.post({ action: 'getClients' }).data as { items: unknown[] };
  assert.equal(list.items.length, 1);
});

test('recurring rules validate frequency and next-due date', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createRecurringRule', body: { name: 'Netflix', amountCents: 1299, frequency: 'monthly', account: 'Paysera', category: 'Subscriptions', nextDueDate: '2026-10-05' } }));
  assert.equal(created.active, true);
  assert.equal(created.autoCreate, false, 'auto-create is opt-in');
  assert.equal(h.post({ action: 'createRecurringRule', body: { name: 'Bad', amountCents: 100, frequency: 'hourly', account: 'Cash', nextDueDate: '2026-10-05' } }).ok, false);
  assert.equal(h.post({ action: 'createRecurringRule', body: { name: 'Bad', amountCents: 100, frequency: 'monthly', account: 'Cash', nextDueDate: 'not-a-date' } }).ok, false);
  const list = h.post({ action: 'getRecurring' }).data as { items: unknown[] };
  assert.equal(list.items.length, 1);
});

/* ─────────────────────────── locking ─────────────────────────── */

test('every mutation takes and releases the script lock', () => {
  const h = ready();
  const before = h.locks();
  h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'Lock', account: 'Cash' } });
  const after = h.locks();
  assert.equal(after.acquired, before.acquired + 1);
  assert.equal(after.released, before.released + 1, 'the lock is always released, even on the happy path');
});

test('a lock failure surfaces as an error and never a partial write', () => {
  const h = createHarness({ sheets: legacySheets(), lockWaitFails: true });
  h.post({ action: 'setupWorkbook' });
  const failing = createHarness({ sheets: h.spreadsheet.getSheets(), lockWaitFails: true });
  failing.post({ action: 'setupWorkbook' });
  const response = failing.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' } });
  assert.equal(response.ok, false);
});

/* ─────────────────────────── forecast input + search ─────────────────────────── */

test('the forecast input merges legacy and app data for the engine', () => {
  const h = ready();
  createTx(h, { type: 'expense', amountCents: 1000, date: '2026-09-26', description: 'Forecast row', account: 'Cash' });
  const input = h.post({ action: 'getForecastInput' }).data as {
    transactions: unknown[];
    pending: unknown[];
    debts: unknown[];
    invoices: unknown[];
    recurring: unknown[];
    accounts: unknown[];
    budget: { categories: unknown[] };
  };
  assert.ok(input.transactions.length >= 4);
  assert.ok(input.pending.length >= 1);
  assert.ok(input.debts.length >= 1);
  assert.ok(input.accounts.length >= 1);
  assert.ok((input.budget.categories as unknown[]).length >= 1);
});

test('search is bounded and spans every entity kind', () => {
  const h = ready();
  h.post({ action: 'createClient', body: { name: 'Searchable Client' } });
  h.post({ action: 'createTransaction', body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'Searchable purchase', account: 'Cash' } });
  const result = h.post({ action: 'search', params: { q: 'searchable', limit: '5' } }).data as { query: string; total: number; truncated: boolean; groups: { kind: string }[] };
  assert.equal(result.query, 'searchable');
  assert.ok(result.total >= 2);
  assert.equal(result.groups.some((g) => g.kind === 'transaction'), true);
  assert.equal(result.groups.some((g) => g.kind === 'client'), true);
  const empty = h.post({ action: 'search', params: { q: '' } }).data as { total: number };
  assert.equal(empty.total, 0);
});

/* ─────────────────────────── dashboard integrity ─────────────────────────── */

test('the dashboard keeps EUR and USD separate and excludes voided rows', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 1000, date: '2026-09-26', description: 'To void', account: 'Cash' }));
  h.post({ action: 'voidTransaction', body: { id: created.id } });
  const dashboard = h.post({ action: 'getDashboard' }).data as {
    asOf: string;
    month: string;
    totalBalance: { EUR?: number; USD?: number };
    monthlySpending: { EUR?: number };
    pendingByCurrency: { EUR?: number };
    debtTotalCents: number;
  };
  assert.match(dashboard.asOf, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(dashboard.month, /^\d{4}-\d{2}$/);
  // 156.33 + 2450 USD, with the non-included "held for me" account excluded.
  assert.equal(dashboard.totalBalance.EUR, 15633);
  assert.equal(dashboard.totalBalance.USD, 245000);
  // Legacy pending 750 EUR.
  assert.equal(dashboard.pendingByCurrency.EUR, 75000);
  // Legacy debt 37.50 EUR.
  assert.equal(dashboard.debtTotalCents, 3750);
});

/* ─────────────────────────── receipts (Drive-resolved) ─────────────────────────── */

const attachReceipt = (h: AppsScriptHarness, body: Record<string, unknown>) =>
  h.post({ action: 'attachReceipt', actor: 'owner', source: 'web', requestId: 'req-1', body });

/** A harness with a Drive that holds the files these tests need. */
const readyWithDrive = (driveFiles: Record<string, { name: string; mimeType: string; size: number }>): AppsScriptHarness => {
  const h = createHarness({ sheets: legacySheets(), driveFiles: { '1MockReceipt0000000000000001': { name: 'receipt.pdf', mimeType: 'application/pdf', size: 12_345 }, ...driveFiles } });
  const setup = h.post({ action: 'setupWorkbook' });
  assert.equal(setup.ok, true, 'setupWorkbook must succeed');
  return h;
};

test('Drive receipt metadata can be resolved read-only for the Supabase backend', () => {
  const h = ready();
  const response = h.post({ action: 'getDriveFileMetadata', params: { fileId: '1MockReceipt0000000000000001' } });
  assert.equal(response.ok, true);
  const ref = response.data as { fileId: string; fileName: string; mimeType: string; size: number };
  assert.equal(ref.fileId, '1MockReceipt0000000000000001');
  assert.equal(ref.fileName, 'receipt.pdf');
  assert.equal(ref.mimeType, 'application/pdf');
  assert.equal(ref.size, 12_345);
});

test('a receipt is attached with metadata resolved from Drive, not from the request', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Market', account: 'Cash' }));
  const before = Number(created.syncVersion ?? 1);
  const response = attachReceipt(h, {
    id: created.id,
    fileId: '1MockReceipt0000000000000001',
    // A caller trying to forge the stored name and type gets ignored.
    fileName: 'totally-different.pdf',
    mimeType: 'image/png',
    size: 7,
    expectedSyncVersion: Number(created.syncVersion),
  });
  assert.equal(response.ok, true);
  const entity = response.entity as { attachment: { fileId: string; fileName: string; mimeType: string; size: number }; syncVersion: number };
  assert.equal(entity.attachment.fileId, '1MockReceipt0000000000000001');
  assert.equal(entity.attachment.fileName, 'receipt.pdf');
  assert.equal(entity.attachment.mimeType, 'application/pdf');
  assert.equal(entity.attachment.size, 12_345);
  assert.equal(entity.syncVersion, before + 1, 'the write is versioned');
  const audit = h.post({ action: 'getAuditLog', params: { entityId: String(created.id) } }).data as { items: { action: string }[]; total: number };
  assert.equal(audit.total, 2, 'create + attach_receipt');
  assert.equal(audit.items[0]?.action, 'attach_receipt');
});

test('the audit log can be filtered to one record, server-side', () => {
  const h = ready();
  const a = entityOf(createTx(h, { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'A', account: 'Cash' }));
  const b = entityOf(createTx(h, { type: 'expense', amountCents: 200, date: '2026-09-26', description: 'B', account: 'Cash' }));
  h.post({ action: 'voidTransaction', body: { id: b.id } });
  const all = h.post({ action: 'getAuditLog', params: { limit: '200' } }).data as { total: number };
  const onlyA = h.post({ action: 'getAuditLog', params: { entityId: String(a.id) } }).data as { items: { entityId: string }[]; total: number };
  assert.equal(onlyA.total, 1);
  assert.equal(onlyA.items.every((entry) => entry.entityId === String(a.id)), true);
  assert.ok(all.total > onlyA.total, 'the unfiltered log still returns everything');
});

test('attaching a file Drive does not know fails with not_found and writes nothing', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Market', account: 'Cash' }));
  const response = attachReceipt(h, { id: created.id, fileId: '1MissingDriveFile00000000001', expectedSyncVersion: Number(created.syncVersion) });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'not_found');
  const reread = h.post({ action: 'getTransactions', params: { pageSize: '10', search: 'Market' } }).data as { items: { attachment?: unknown }[] };
  assert.equal(reread.items[0]?.attachment, undefined, 'the row must be untouched');
});

test('a Drive file of an unsupported type is refused', () => {
  const h = readyWithDrive({ '1MockExecutable000000000001': { name: 'installer.exe', mimeType: 'application/x-msdownload', size: 4_000_000 } });
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Software', account: 'Cash' }));
  const response = attachReceipt(h, { id: created.id, fileId: '1MockExecutable000000000001', expectedSyncVersion: Number(created.syncVersion) });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'unsupported_file_type');
});

test('a Drive file over the 25 MB limit is refused', () => {
  const h = readyWithDrive({ '1MockOversizedFile0000000001': { name: 'scan.pdf', mimeType: 'application/pdf', size: 26 * 1024 * 1024 } });
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Scan', account: 'Cash' }));
  const response = attachReceipt(h, { id: created.id, fileId: '1MockOversizedFile0000000001', expectedSyncVersion: Number(created.syncVersion) });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'upload_too_large');
});

test('an extension that does not match the Drive mime type is refused', () => {
  const h = readyWithDrive({ '1MockMismatchedExt000000001': { name: 'photo.pdf', mimeType: 'image/png', size: 1024 } });
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Photo', account: 'Cash' }));
  const response = attachReceipt(h, { id: created.id, fileId: '1MockMismatchedExt000000001', expectedSyncVersion: Number(created.syncVersion) });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'unsupported_file_type');
});

test('a legacy transaction cannot receive a receipt', () => {
  const h = ready();
  const legacy = h.post({ action: 'getTransactions', params: { pageSize: '50' } }).data as { items: { id: string; legacy: boolean }[] };
  const firstLegacy = legacy.items.find((item) => item.legacy);
  assert.ok(firstLegacy, 'the fixture has a legacy row');
  const response = attachReceipt(h, { id: firstLegacy.id, fileId: '1MockReceipt0000000000000001' });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'not_found');
});

test('attaching without the Drive scope reports config_missing', () => {
  const h = createHarness({ sheets: legacySheets() });
  h.post({ action: 'setupWorkbook' });
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Market', account: 'Cash' }));
  // Remove the Drive global to emulate a project that never granted the scope.
  h.context.DriveApp = undefined;
  const response = attachReceipt(h, { id: created.id, fileId: '1MockReceipt0000000000000001', expectedSyncVersion: Number(created.syncVersion) });
  assert.equal(response.ok, false);
  assert.equal((response.error as { code: string }).code, 'config_missing');
});

test('a receipt attach is refused on a stale version, and the newer one survives', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Market', account: 'Cash' }));
  const before = Number(created.syncVersion ?? 1);

  // Somebody else attaches first, so the client's view is now stale.
  const first = attachReceipt(h, { id: created.id, fileId: '1MockReceipt0000000000000001', expectedSyncVersion: before });
  assert.equal(first.ok, true);
  const after = (first.entity as { syncVersion: number }).syncVersion;
  assert.equal(after, before + 1);

  // A second attach based on the ORIGINAL version must be refused, not applied.
  const stale = attachReceipt(h, { id: created.id, fileId: '1MockReceipt0000000000000002', expectedSyncVersion: before });
  assert.equal(stale.ok, false);
  assert.equal((stale.error as { code: string }).code, 'version_conflict');

  // The winner is untouched.
  const reread = h.post({ action: 'getTransactions', params: { pageSize: '10', search: 'Market' } }).data as { items: { attachment?: { fileId: string }; syncVersion?: number }[] };
  assert.equal(reread.items[0]?.attachment?.fileId, '1MockReceipt0000000000000001');
  assert.equal(reread.items[0]?.syncVersion, after);
});

test('a receipt detach is refused on a stale version, and the newer one survives', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Market', account: 'Cash' }));
  const before = Number(created.syncVersion ?? 1);
  attachReceipt(h, { id: created.id, fileId: '1MockReceipt0000000000000001', expectedSyncVersion: before });

  const stale = h.post({ action: 'detachReceipt', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, expectedSyncVersion: before } });
  assert.equal(stale.ok, false);
  assert.equal((stale.error as { code: string }).code, 'version_conflict');

  const reread = h.post({ action: 'getTransactions', params: { pageSize: '10', search: 'Market' } }).data as { items: { attachment?: { fileId: string } }[] };
  assert.equal(reread.items[0]?.attachment?.fileId, '1MockReceipt0000000000000001', 'the receipt must still be attached');
});

test('a correct expectedSyncVersion is accepted', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'expense', amountCents: 3500, date: '2026-09-26', description: 'Market', account: 'Cash' }));
  const ok = attachReceipt(h, { id: created.id, fileId: '1MockReceipt0000000000000001', expectedSyncVersion: Number(created.syncVersion ?? 1) });
  assert.equal(ok.ok, true);
});

test('an update cannot turn a transfer into a self-transfer', () => {
  const h = ready();
  const created = entityOf(createTx(h, { type: 'transfer', amountCents: 5000, date: '2026-09-26', description: 'To bank', account: 'Cash', destinationAccount: 'Bank' }));

  // Renaming the source to the destination would make the row a Cash -> Cash
  // transfer, which createTransaction_ refuses. The update path must refuse it too.
  const viaAccount = h.post({ action: 'updateTransaction', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, account: 'Bank', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(viaAccount.ok, false, 'renaming the source account must be refused');
  assert.equal((viaAccount.error as { code: string }).code, 'validation_failed');

  // Same thing via the destination side.
  const viaDestination = h.post({ action: 'updateTransaction', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, destinationAccount: 'Cash', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(viaDestination.ok, false, 'renaming the destination account must be refused');
  assert.equal((viaDestination.error as { code: string }).code, 'validation_failed');

  // The row is unchanged.
  const reread = h.post({ action: 'getTransactions', params: { pageSize: '10', search: 'To bank' } }).data as { items: { account: string; destinationAccount?: string }[] };
  assert.equal(reread.items[0]?.account, 'Cash');
  assert.equal(reread.items[0]?.destinationAccount, 'Bank');
});

test('an update cannot break a currency exchange invariant', () => {
  const h = ready();
  const created = entityOf(
    createTx(h, { type: 'currencyExchange', amountCents: 10000, currency: 'EUR', date: '2026-09-26', description: 'Buy USD', account: 'Bank', destinationAccount: 'PayPal', destinationAmountCents: 10800, destinationCurrency: 'USD', appliedRate: 1.08 }),
  );

  // Setting the destination currency to the source currency makes the recorded
  // "exchange" meaningless, and the received amount would no longer match.
  const sameCurrency = h.post({ action: 'updateTransaction', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, destinationCurrency: 'EUR', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(sameCurrency.ok, false);
  assert.equal((sameCurrency.error as { code: string }).code, 'validation_failed');

  // A zero or absent received amount would leave a lie on the ledger.
  const badAmount = h.post({ action: 'updateTransaction', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, destinationAmountCents: 0, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(badAmount.ok, false);
  assert.equal((badAmount.error as { code: string }).code, 'validation_failed');

  // The row is unchanged.
  const reread = h.post({ action: 'getTransactions', params: { pageSize: '10', search: 'Buy USD' } }).data as { items: { destinationCurrency?: string; destinationAmount?: number }[] };
  assert.equal(reread.items[0]?.destinationCurrency, 'USD');
  assert.equal(reread.items[0]?.destinationAmount, 108);
});

test('an invoice cannot be marked paid without a payment', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createInvoice', actor: 'owner', source: 'web', requestId: 'req-1', body: { clientName: 'Client X', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }] } }) as never) as Record<string, unknown>;

  // Nothing has been paid. Writing "paid" here would make the invoice list
  // disagree with the outstanding total the dashboard is built from.
  const forged = h.post({ action: 'updateInvoice', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, status: 'paid', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(forged.ok, false, 'a client must not be able to declare an invoice paid');
  assert.equal((forged.error as { code: string }).code, 'validation_failed');
});

test('an invoice with payments cannot be reverted to draft', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createInvoice', actor: 'owner', source: 'web', requestId: 'req-1', body: { clientName: 'Client Y', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }], status: 'sent' } }) as never) as Record<string, unknown>;
  const paid = h.post({ action: 'recordInvoicePayment', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, amountCents: 4000, createTransaction: false, expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(paid.ok, true);

  // Reverting to draft would orphan the recorded payment: cancelling would then
  // be allowed and the money would stop being counted anywhere.
  const revert = h.post({ action: 'updateInvoice', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, status: 'draft', expectedSyncVersion: Number((paid.entity as { entity: { syncVersion: number } }).entity.syncVersion) } });
  assert.equal(revert.ok, false, 'a paid invoice must not be reverted to draft');
  assert.equal((revert.error as { code: string }).code, 'validation_failed');
});

test('a draft invoice can still be sent', () => {
  const h = ready();
  const created = entityOf(h.post({ action: 'createInvoice', actor: 'owner', source: 'web', requestId: 'req-1', body: { clientName: 'Client Z', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }] } }) as never) as Record<string, unknown>;
  assert.equal((created.status as string), 'draft');
  const sent = h.post({ action: 'updateInvoice', actor: 'owner', source: 'web', requestId: 'req-1', body: { id: created.id, status: 'sent', expectedSyncVersion: Number(created.syncVersion) } });
  assert.equal(sent.ok, true, 'sending a draft is a legitimate edit');
  assert.equal((sent.entity as { status: string }).status, 'sent');
});

test('a locale-formatted amount is still parsed after the narrow display read', () => {
  // The parser fetches DISPLAY values only for the date and the amount now, to
  // keep a 5000-row read affordable. This proves those two columns are still
  // enough: a comma-decimal amount must land as real cents, not silently become
  // 0 and quietly zero the dashboard.
  const h = ready();
  const dashboard = h.post({ action: 'getDashboard' }).data as {
    monthlySpending: { EUR?: number };
    previousMonthSpending: { EUR?: number };
    totalBalance: { EUR?: number };
  };
  // The fixture renders its numbers in the `al` locale, i.e. "-20,00". If the
  // narrow display read stopped supplying the amount, every one of these would
  // silently become 0.
  // September spending is the fixture's -20 EUR row. In the `al` locale that
  // renders as "-20,00", so it only reaches 2000 cents if the narrow display
  // read still supplies the amount column. Were it broken, this would be 0 and
  // the whole month would silently vanish.
  assert.equal(dashboard.monthlySpending.EUR, 2000);
  assert.equal(dashboard.totalBalance.EUR, 15633);

  // A row whose amount is only present as a display string still parses.
  const parsed = h.post({ action: 'getTransactions', params: { pageSize: '50' } }).data as { items: { amount: number; currency: string }[] };
  const byDescription = (text: string) => parsed.items.find((item) => item.description === text);
  assert.equal(byDescription('Subscription')?.amount, 20);
  assert.equal(byDescription('Client payment')?.amount, 850);
  assert.equal(byDescription('Client payment')?.currency, 'EUR');
});

test('the transaction read asks for display values on the date and amount columns only', () => {
  // This is the contract the performance fix relies on. If a future change
  // widens the display range, the cold dashboard read gets slow again, so the
  // guard is a test rather than a comment.
  const h = ready();
  const sheet = h.spreadsheet.getSheetByName('Transaksionet') as unknown as {
    getRange: (row: number, col: number, rows: number, cols: number) => { getValues: () => unknown[][]; getDisplayValues: () => string[][] };
  };
  const displayColumns: number[] = [];
  const original = sheet.getRange.bind(sheet);
  sheet.getRange = (row: number, col: number, rows: number, cols: number) => {
    const range = original(row, col, rows, cols);
    return {
      ...range,
      getDisplayValues: () => {
        displayColumns.push(col);
        return range.getDisplayValues();
      },
    } as never;
  };
  h.post({ action: 'getDashboard' });
  const ledgerDisplayColumns = displayColumns.filter((column) => column <= 11);
  assert.ok(ledgerDisplayColumns.length > 0, 'the ledger read must still use display values');
  // Only the date (1) and the amount (4) are formatted values; the rest are text
  // that reads identically raw or displayed.
  for (const column of ledgerDisplayColumns) {
    assert.ok(column === 1 || column === 4, `unexpected display read on ledger column ${column}`);
  }
});
