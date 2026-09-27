import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { projectRow, searchText, SINGLETON_KINDS } from '../../api/_lib/entity-row.ts';

/**
 * The projected columns are what the adapter filters, orders, searches and locks
 * on, and the importer writes them. These tests lock that mapping, and the last
 * one makes sure the importer keeps using this exact module rather than growing
 * its own copy of the projection.
 */

test('a transaction row projects the columns every transaction filter uses', () => {
  const row = projectRow('transaction', {
    id: 'tx_1', date: '2026-09-27', account: 'Cash', description: 'Client payment', amount: 25,
    currency: 'EUR', type: 'income', category: 'Freelance / Client', scope: 'business',
    status: 'active', syncVersion: 3, updatedAt: '2026-09-27T10:00:00.000Z', createdAt: '2026-09-20T08:00:00.000Z',
  });
  assert.equal(row.kind, 'transaction');
  assert.equal(row.id, 'tx_1');
  assert.equal(row.date, '2026-09-27');
  assert.equal(row.month, '2026-09');
  assert.equal(row.account, 'Cash');
  assert.equal(row.category, 'Freelance / Client');
  assert.equal(row.type, 'income');
  assert.equal(row.scope, 'business');
  assert.equal(row.currency, 'EUR');
  assert.equal(row.status, 'active');
  assert.equal(row.sync_version, 3);
  assert.equal(row.legacy, false);
  assert.equal(row.created_at, '2026-09-20T08:00:00.000Z');
  assert.equal(row.updated_at, '2026-09-27T10:00:00.000Z');
  assert.equal(row.search_text, 'client payment cash freelance / client');
  assert.equal(row.sort_at, '2026-09-27T10:00:00.000Z');
  assert.equal(row.position, undefined, 'a write must never claim a source position');
});

test('accounts project their name as the account key, which is how balance effects resolve', () => {
  const row = projectRow('account', { id: 'acct_1', name: 'Raiffeisen (Enis)', type: 'Bank', source: 'Imported', balanceCents: 23_944, currency: 'EUR', includeInTotal: true, status: 'active' });
  assert.equal(row.account, 'Raiffeisen (Enis)');
  assert.equal(row.currency, 'EUR');
  assert.equal(row.date, null);
  assert.equal(row.month, null);
});

test('an account with a different currency gets a different row and never merges', () => {
  const eur = projectRow('account', { id: 'a', name: 'Cash', currency: 'EUR', balanceCents: 100 });
  const usd = projectRow('account', { id: 'b', name: 'Cash', currency: 'USD', balanceCents: 0 });
  assert.equal(eur.account, usd.account);
  assert.notEqual(eur.currency, usd.currency);
});

test('an invoice projects its number as the sortable reference and its issue date', () => {
  const row = projectRow('invoice', {
    id: 'inv_1', invoiceNumber: 'INV-0042', clientName: 'Acme', currency: 'EUR', status: 'sent',
    issueDate: '2026-09-01', dueDate: '2026-09-15', totalCents: 100_000, syncVersion: 2,
  });
  assert.equal(row.ref, 'INV-0042');
  assert.equal(row.date, '2026-09-01');
  assert.equal(row.status, 'sent');
  assert.equal(row.search_text, 'inv-0042 acme');
});

test('an audit row projects the indexed entity it describes', () => {
  const row = projectRow('audit', {
    id: 'aud_1', entityType: 'transaction', entityId: 'tx_1', action: 'update', at: '2026-09-27T11:00:00.000Z',
    actor: 'owner', source: 'web', previousSyncVersion: 1, newSyncVersion: 2,
  });
  assert.equal(row.entity_type, 'transaction');
  assert.equal(row.entity_id, 'tx_1');
  assert.equal(row.date, null);
  assert.equal(row.sort_at, '2026-09-27T11:00:00.000Z');
  assert.equal(row.search_text, 'transaction tx_1 update owner web');
});

test('the importer records the source row order and the adapter leaves it alone', () => {
  const document = { id: 'debt_1', creditor: 'Bank', type: 'personal', originalAmountCents: 100, remainingAmountCents: 50, dueDate: '2027-01-01' };
  assert.equal(projectRow('debt', document, { position: 7 }).position, 7);
  assert.equal(projectRow('debt', document).position, undefined);
  assert.equal('position' in projectRow('debt', document), true, 'the key is present so JSON.stringify can drop it');
  assert.equal(JSON.stringify(projectRow('debt', document)).includes('position'), false);
});

test('singleton documents are always stored under one row id', () => {
  assert.deepEqual([...SINGLETON_KINDS], ['budget', 'car-goal', 'settings']);
  for (const kind of SINGLETON_KINDS) {
    assert.equal(projectRow(kind, { month: '2026-09', syncVersion: 1 }).id, 'singleton');
  }
});

test('a non-ISO date never reaches the indexed date column', () => {
  const row = projectRow('transaction', { id: 'tx_1', date: 'not a date', account: 'Cash', amount: 1, type: 'expense' });
  assert.equal(row.date, null);
  assert.equal(row.month, null);
});

test('search text is lowercase and skips absent fields', () => {
  assert.equal(searchText('client', { name: 'Acme Labs', company: '', email: 'HI@Acme.test' }), 'acme labs hi@acme.test');
  assert.equal(searchText('car-goal', { currentCents: 1 }), '');
});

test('the import script projects through this same module', () => {
  const source = readFileSync(fileURLToPath(new URL('../../scripts/supabase/import-from-sheets.mjs', import.meta.url)), 'utf8');
  assert.match(source, /from '\.\.\/\.\.\/api\/_lib\/entity-row\.ts'/);
  assert.match(source, /projectRow\(kind, item, options\)/);
  assert.doesNotMatch(source, /search_text:/, 'the projection must not be re-implemented in the script');
});
