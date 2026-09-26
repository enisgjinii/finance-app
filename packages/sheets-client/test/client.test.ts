import test from 'node:test';
import assert from 'node:assert/strict';
import { createFinanceApi } from '../src/finance-api.ts';
import { createMockTransport } from '../src/transports/mock.ts';
import { FinanceApiError } from '../src/errors.ts';
import { createGatewayTransport, WRITE_PATHS } from '../src/transports/http.ts';
import { toCents } from '@finance/engine';
import { WRITE_ACTIONS } from '@finance/validation';
import type { Transport } from '../src/transport.ts';

const api = () => createFinanceApi(createMockTransport());

/* ─────────────────────────── reads ─────────────────────────── */

test('mock mode returns a validated dashboard with separated currencies', async () => {
  const data = await api().dashboard.get();
  assert.equal(data.asOf, '2026-09-26');
  assert.ok(data.totalBalance.EUR !== undefined);
  assert.ok(data.totalBalance.USD !== undefined);
  assert.notEqual(data.totalBalance.EUR, data.totalBalance.USD);
  assert.ok(data.availableMoneyCents <= (data.totalBalance.EUR ?? 0));
});

test('derived reads are computed, not faked', async () => {
  const client = api();
  const [overview, analytics, forecast, search] = await Promise.all([
    client.overview.get(),
    client.analytics.get({ currency: 'EUR' }),
    client.forecast.get(),
    client.search.query('client'),
  ]);
  assert.equal(overview.writeCapability.enabled, true);
  assert.equal(analytics.currency, 'EUR');
  assert.equal(analytics.rolling.length, 3);
  assert.deepEqual(forecast.horizons.map((h) => h.days), [7, 30, 90]);
  assert.ok(forecast.horizons.every((h) => h.confidence >= 0 && h.confidence <= 100));
  assert.ok(search.total > 0);
  assert.ok(search.groups.some((g) => g.kind === 'transaction'));
});

test('forecast always distinguishes known from estimated', async () => {
  const { horizons } = await api().forecast.get();
  for (const horizon of horizons) {
    for (const item of horizon.items) {
      assert.ok(item.kind === 'known' || item.kind === 'estimated');
      assert.ok(item.source === 'pending' || item.source === 'invoice' || item.source === 'recurring' || item.source === 'average');
    }
  }
});

test('a malformed upstream payload is rejected as invalid_response, not returned', async () => {
  const broken: Transport = {
    read: async () => ({ ok: true, data: { asOf: 'not-a-date' } }),
    write: async () => ({ ok: true, entity: {} }),
  };
  await assert.rejects(createFinanceApi(broken).dashboard.get(), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'invalid_response');
    return true;
  });
});

test('a gateway error body is surfaced with its stable code', async () => {
  const failing: Transport = {
    read: async () => ({ ok: false, error: { code: 'auth_required', message: 'Sign in.' } }),
    write: async () => ({ ok: false, error: { code: 'auth_required', message: 'Sign in.' } }),
  };
  const client = createFinanceApi(failing);
  await assert.rejects(client.dashboard.get(), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'auth_required');
    assert.equal(error.status, 401);
    assert.equal(error.retryable, false);
    return true;
  });
});

/* ─────────────────────────── transaction writes ─────────────────────────── */

test('creating a transaction stores integer cents and shows up in the list', async () => {
  const client = api();
  const created = await client.transactions.create({
    type: 'expense',
    amountCents: 3500,
    date: '2026-09-26',
    description: 'Dinner',
    account: 'Cash',
    category: 'Food & Restaurants',
  });
  assert.equal(created.id.startsWith('tx_mock_'), true);
  assert.equal(created.amount, 35);
  assert.equal(created.syncVersion, 1);
  assert.equal(created.status, 'active');

  const page = await client.transactions.list({ search: 'Dinner' });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].id, created.id);
});

test('an idempotency key replays instead of duplicating', async () => {
  const client = api();
  const body = { type: 'expense', amountCents: 1000, date: '2026-09-26', description: 'Idem', account: 'Cash', category: 'Food', idempotencyKey: 'idem-key-0001' };
  const first = await client.transactions.create(body);
  const second = await client.transactions.create(body);
  assert.equal(second.id, first.id);
  const page = await client.transactions.list({ search: 'Idem' });
  assert.equal(page.items.length, 1);
});

test('the client rejects an invalid mutation before it reaches the gateway', async () => {
  let called = false;
  const spy: Transport = {
    read: async () => ({ ok: true, data: {} }),
    write: async () => {
      called = true;
      return { ok: true, entity: {} };
    },
  };
  await assert.rejects(createFinanceApi(spy).transactions.create({ type: 'expense', amountCents: 0, date: '2026-09-26', description: 'x', account: 'Cash' }), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'validation_failed');
    return true;
  });
  assert.equal(called, false, 'the request must never leave the client');
});

test('a transfer without a destination account is rejected client-side', async () => {
  await assert.rejects(api().transactions.create({ type: 'transfer', amountCents: 1000, date: '2026-09-26', description: 'x', account: 'Cash' }), /destination account/i);
});

test('a currency exchange requires the real rate and received amount', async () => {
  await assert.rejects(
    api().transactions.create({ type: 'currencyExchange', amountCents: 10000, date: '2026-09-26', description: 'EUR→USD', account: 'Cash', destinationAccount: 'PayPal', destinationAmountCents: 10800, destinationCurrency: 'USD' }),
    /rate you actually got/i,
  );
  const created = await api().transactions.create({
    type: 'currencyExchange',
    amountCents: 10000,
    date: '2026-09-26',
    description: 'EUR→USD',
    account: 'Cash',
    destinationAccount: 'PayPal',
    destinationAmountCents: 10800,
    destinationCurrency: 'USD',
    appliedRate: 1.08,
  });
  assert.equal(created.appliedRate, 1.08);
  assert.equal(created.destinationAmount, 108);
});

test('a stale expectedSyncVersion yields version_conflict and no data loss', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 500, date: '2026-09-26', description: 'Versioned', account: 'Cash', category: 'Food' });
  const updated = await client.transactions.update(created.id, { amountCents: 600, expectedSyncVersion: 1 });
  assert.equal(updated.syncVersion, 2);
  await assert.rejects(client.transactions.update(created.id, { amountCents: 700, expectedSyncVersion: 1 }), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'version_conflict');
    assert.equal(error.status, 409);
    return true;
  });
  const current = await client.transactions.get(created.id);
  assert.equal(current?.amount, 6, 'the stale write must not have been applied');
});

test('voiding keeps the row, removes it from totals, and is auditable', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 900, date: '2026-09-26', description: 'Void me', account: 'Cash', category: 'Food' });
  const before = await client.dashboard.get();
  const voided = await client.transactions.void(created.id, { reason: 'duplicate entry' });
  assert.equal(voided.status, 'void');
  const after = await client.dashboard.get();
  assert.ok((after.monthlySpending.EUR ?? 0) < (before.monthlySpending.EUR ?? 0));

  const page = await client.transactions.list({ search: 'Void me' });
  assert.equal(page.items.length, 1, 'the record is retained, not deleted');
  const audit = await client.audit.list({ limit: 50 });
  assert.ok(audit.items.some((e) => e.action === 'void' && e.entityId === created.id));
});

test('a voided transaction cannot be edited', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 100, date: '2026-09-26', description: 'Frozen', account: 'Cash', category: 'Food' });
  await client.transactions.void(created.id);
  await assert.rejects(client.transactions.update(created.id, { amountCents: 200 }), /voided/i);
});

/* ─────────────────────────── pending / debts / budget ─────────────────────────── */

test('marking a pending payment paid creates exactly one linked income transaction', async () => {
  const client = api();
  const pending = await client.pending.create({ client: 'Acme Ltd', amountCents: 175000, addedAt: '2026-09-26', dueDate: '2026-10-10' });
  const first = await client.pending.markPaid(pending.id, { createTransaction: true });
  assert.equal(first.entity.status, 'paid');
  assert.ok(first.transaction);
  const second = await client.pending.markPaid(pending.id, { createTransaction: true });
  assert.ok(!second.transaction, 'a second mark-paid must not create another transaction');
  const search = await client.transactions.list({ search: 'Acme Ltd' });
  assert.equal(search.items.length, 1);
});

test('mark-paid with createTransaction:false leaves the ledger untouched', async () => {
  const client = api();
  const pending = await client.pending.create({ client: 'No Ledger', amountCents: 10000, addedAt: '2026-09-26' });
  const result = await client.pending.markPaid(pending.id, { createTransaction: false });
  assert.equal(result.entity.status, 'paid');
  assert.equal(result.transaction, null);
  const search = await client.transactions.list({ search: 'No Ledger' });
  assert.equal(search.items.length, 0);
});

test('marking a pending payment paid updates the dashboard and receivables', async () => {
  const client = api();
  const before = await client.overview.get();
  const pending = await client.pending.create({ client: 'Movers', amountCents: 50000, addedAt: '2026-09-26' });
  const withNew = await client.overview.get();
  assert.equal(withNew.pendingClientCount, before.pendingClientCount + 1);
  assert.equal(withNew.pendingReceivables.EUR, (before.pendingReceivables.EUR ?? 0) + 50000);

  await client.pending.markPaid(pending.id);
  const after = await client.overview.get();
  assert.equal(after.pendingClientCount, before.pendingClientCount, 'the paid row no longer counts as a client');
  assert.equal(after.pendingReceivables.EUR, before.pendingReceivables.EUR, 'the amount left the receivables bucket');
});

test('a debt payment reduces the remaining amount and preserves history', async () => {
  const client = api();
  const debt = await client.debts.create({ creditor: 'Bank', originalAmountCents: 100000, minimumPaymentCents: 5000, type: 'personal' });
  assert.equal(debt.remainingAmountCents, 100000);
  const result = await client.debts.recordPayment(debt.id, { amountCents: 25000 });
  assert.equal(result.entity.remainingAmountCents, 75000);
  assert.equal(result.entity.percentagePaid, 25);
  assert.equal(result.entity.payments?.length, 1);
  assert.equal(result.transaction, null, 'debt payment does not create a transaction by default');
});

test('an over-payment on a debt is rejected', async () => {
  const client = api();
  const debt = await client.debts.create({ creditor: 'Bank', originalAmountCents: 10000, type: 'personal' });
  await assert.rejects(client.debts.recordPayment(debt.id, { amountCents: 20000 }), /exceeds the remaining debt/i);
});

test('a debt can only be closed once it is fully settled', async () => {
  const client = api();
  const debt = await client.debts.create({ creditor: 'Bank', originalAmountCents: 10000, type: 'personal' });
  await assert.rejects(client.debts.close(debt.id), /final payment/i);
  await client.debts.recordPayment(debt.id, { amountCents: 10000 });
  const closed = await client.debts.close(debt.id);
  assert.equal(closed.status, 'closed');
});

test('a budget limit update changes only the named category', async () => {
  const client = api();
  const before = await client.budget.get();
  const after = await client.budget.update({ categoryLimits: { Shopping: 30000 } });
  const shopping = after.categories.find((c) => c.name === 'Shopping');
  assert.ok(shopping);
  assert.equal(shopping.limitCents, 30000);
  assert.equal(after.protectedReserveCents, before.protectedReserveCents);
});

test('an unknown budget category is rejected rather than silently ignored', async () => {
  await assert.rejects(api().budget.update({ categoryLimits: { Nonexistent: 1000 } }), /Unknown budget category/);
});

/* ─────────────────────────── invoices ─────────────────────────── */

test('an invoice is numbered sequentially and totals are exact in cents', async () => {
  const client = api();
  const before = await client.settings.get();
  const invoice = await client.invoices.create({
    clientName: 'Acme Ltd',
    currency: 'EUR',
    lineItems: [
      { description: 'Dev', quantityMilli: 2000, unitPriceCents: 50000, taxRateBasisPoints: 2000 },
      { description: 'Hosting', quantityMilli: 12000, unitPriceCents: 1000 },
    ],
    discountCents: 2000,
  });
  assert.equal(invoice.invoiceNumber, 'INV-0003');
  assert.equal(invoice.subtotalCents, 100000 + 12000);
  assert.equal(invoice.taxCents, 20000);
  assert.equal(invoice.discountCents, 2000);
  assert.equal(invoice.totalCents, 100000 + 12000 + 20000 - 2000);
  assert.equal(invoice.remainingCents, invoice.totalCents);
  assert.equal(invoice.status, 'draft');

  const after = await client.settings.get();
  assert.equal(after.invoiceNextNumber, before.invoiceNextNumber + 1, 'the counter advanced');
});

test('invoice payments track remaining and create one linked income transaction on settlement', async () => {
  const client = api();
  const invoice = await client.invoices.create({
    clientName: 'Payable Ltd',
    lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 100000 }],
    status: 'sent',
  });
  const partial = await client.invoices.recordPayment(invoice.id, { amountCents: 40000 });
  assert.equal(partial.entity.status, 'partially_paid');
  assert.equal(partial.entity.remainingCents, 60000);
  assert.equal(partial.transaction, null, 'a partial payment does not settle the invoice');

  const settled = await client.invoices.recordPayment(invoice.id, { amountCents: 60000 });
  assert.equal(settled.entity.status, 'paid');
  assert.equal(settled.entity.remainingCents, 0);
  assert.ok(settled.transaction);
  assert.equal(settled.transaction.type, 'income');
  assert.equal(settled.transaction.amount, invoice.totalCents / 100);

  const replay = await client.invoices.recordPayment(invoice.id, { amountCents: 0 }).catch(() => null);
  assert.equal(replay, null, 'a zero payment is rejected');
});

test('an over-payment on an invoice is rejected', async () => {
  const client = api();
  const invoice = await client.invoices.create({ clientName: 'Payable', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }], status: 'sent' });
  await assert.rejects(client.invoices.recordPayment(invoice.id, { amountCents: 20000 }), /exceeds the invoice total/i);
});

test('a draft invoice cannot receive a payment', async () => {
  const client = api();
  const invoice = await client.invoices.create({ clientName: 'Draft Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 10000 }] });
  await assert.rejects(client.invoices.recordPayment(invoice.id, { amountCents: 1000 }), /Send the invoice/i);
});

test('an invoice with recorded payments cannot be cancelled', async () => {
  const client = api();
  const invoice = await client.invoices.create({ clientName: 'Cancel Co', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 50000 }], status: 'sent' });
  await client.invoices.recordPayment(invoice.id, { amountCents: 10000 });
  await assert.rejects(client.invoices.cancel(invoice.id), /recorded payments/i);
});

test('duplicating an invoice produces a fresh draft with a new number', async () => {
  const client = api();
  const original = await client.invoices.create({ clientName: 'Repeat Ltd', lineItems: [{ description: 'Work', quantityMilli: 1000, unitPriceCents: 30000 }], status: 'sent' });
  const copy = await client.invoices.duplicate(original.id);
  assert.notEqual(copy.id, original.id);
  assert.notEqual(copy.invoiceNumber, original.invoiceNumber);
  assert.equal(copy.status, 'draft');
  assert.equal(copy.amountPaidCents, 0);
  assert.equal(copy.lineItems.length, original.lineItems.length);
});

test('invoice list exposes aggregate totals', async () => {
  const page = await api().invoices.list();
  assert.ok(page.items.length > 0);
  assert.equal(page.totals.billedCents, page.items.reduce((sum, i) => sum + i.totalCents, 0));
  assert.equal(page.totals.outstandingCents, page.items.reduce((sum, i) => sum + i.remainingCents, 0));
});

/* ─────────────────────────── attachments ─────────────────────────── */

test('a receipt is attached from a Drive id, with metadata resolved server-side', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 2500, date: '2026-09-26', description: 'With receipt', account: 'Cash', category: 'Food' });
  // The request carries only the id: name, type and size come from Drive.
  const attached = await client.transactions.attachReceipt(created.id, { fileId: '1MockReceipt0000000000000001' });
  assert.equal(attached.attachment?.fileId, '1MockReceipt0000000000000001');
  assert.equal(attached.attachment?.fileName, 'receipt-2026-09-26.pdf');
  assert.equal(attached.attachment?.mimeType, 'application/pdf');
  assert.equal(attached.attachment?.size, 12_345);
  const detached = await client.transactions.detachReceipt(created.id);
  assert.equal(detached.attachment, undefined);
});

test('a client cannot forge attachment metadata — Drive decides the type', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 2500, date: '2026-09-26', description: 'Forged receipt', account: 'Cash', category: 'Food' });
  await assert.rejects(
    // The extra fields are stripped by the request schema; the real file decides.
    client.transactions.attachReceipt(created.id, { fileId: '1MockReceipt0000000000000003', fileName: 'invoice.pdf', mimeType: 'application/pdf', size: 100 } as never),
    (error: unknown) => {
      assert.ok(error instanceof FinanceApiError);
      assert.equal(error.code, 'unsupported_file_type');
      return true;
    },
  );
});

test('attaching an unknown Drive id fails with not_found and writes nothing', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 2500, date: '2026-09-26', description: 'Missing receipt', account: 'Cash', category: 'Food' });
  await assert.rejects(client.transactions.attachReceipt(created.id, { fileId: 'drive-does-not-exist' }), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'not_found');
    return true;
  });
  const after = await client.transactions.get(created.id);
  assert.equal(after?.attachment, undefined);
});

/* ─────────────────────────── gateway transport ─────────────────────────── */

test('the gateway transport never puts the Apps Script token in a URL', async () => {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return new Response(JSON.stringify({ ok: true, data: { items: [] } }), { status: 200, headers: { 'Content-Type': 'application/json', 'x-request-id': 'req-1' } });
  }) as unknown as typeof fetch;
  const transport = createGatewayTransport({ baseUrl: 'https://api.example.com', fetchImpl });
  await transport.read('accounts');
  assert.match(seen[0], /^https:\/\/api\.example\.com\/api\/finance\/accounts$/);
  assert.equal(seen[0].includes('token'), false);
});

test('the gateway transport sends the idempotency key as a header', async () => {
  let init: RequestInit | undefined;
  const fetchImpl = (async (_input: RequestInfo | URL, options?: RequestInit) => {
    init = options;
    return new Response(JSON.stringify({ ok: true, entity: {} }), { status: 200 });
  }) as unknown as typeof fetch;
  const transport = createGatewayTransport({ baseUrl: 'https://api.example.com', fetchImpl });
  await transport.write('transactions:create', { type: 'expense', idempotencyKey: 'abc-12345' });
  assert.equal((init?.headers as Record<string, string>)['Idempotency-Key'], 'abc-12345');
  assert.equal(init?.method, 'POST');
});

test('a network failure becomes a retryable FinanceApiError', async () => {
  const fetchImpl = (async () => {
    throw new Error('ECONNREFUSED');
  }) as unknown as typeof fetch;
  const transport = createGatewayTransport({ baseUrl: 'https://api.example.com', fetchImpl });
  await assert.rejects(transport.read('dashboard'), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'network');
    assert.equal(error.retryable, true);
    return true;
  });
});

test('an aborted request becomes a timeout, not a network error', async () => {
  const fetchImpl = ((_input: RequestInfo | URL, options?: RequestInit) =>
    new Promise((_resolve, reject) => {
      options?.signal?.addEventListener('abort', () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      });
    })) as unknown as typeof fetch;
  const transport = createGatewayTransport({ baseUrl: 'https://api.example.com', fetchImpl, timeoutMs: 5 });
  await assert.rejects(transport.read('dashboard'), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'timeout');
    return true;
  });
});

test('every write action key has exactly one gateway path', () => {
  const actions = Object.keys(WRITE_ACTIONS).sort();
  assert.deepEqual(Object.keys(WRITE_PATHS).sort(), actions);
  for (const [key, path] of Object.entries(WRITE_PATHS)) assert.ok(path.startsWith('/api/finance/'), key);
});

test('toCents is the only place a float becomes money', () => {
  assert.equal(toCents(35.0), 3500);
  const created = toCents(19.99);
  assert.equal(created, 1999);
});

test('an extension that contradicts the Drive MIME type is refused', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 2500, date: '2026-09-26', description: 'Mismatched', account: 'Cash', category: 'Food' });
  // Drive says this is a PNG; the file is named .pdf. Apps Script refuses this,
  // so mock mode must refuse it too or dev would pass where production fails.
  await assert.rejects(client.transactions.attachReceipt(created.id, { fileId: '1MockReceipt0000000000000004' }), (error: unknown) => {
    assert.ok(error instanceof FinanceApiError);
    assert.equal(error.code, 'unsupported_file_type');
    return true;
  });
});

test('a stale receipt attach is refused and the newer attachment survives', async () => {
  const client = api();
  const created = await client.transactions.create({ type: 'expense', amountCents: 2500, date: '2026-09-26', description: 'Receipt race', account: 'Cash', category: 'Food' });
  const first = await client.transactions.attachReceipt(created.id, { fileId: '1MockReceipt0000000000000001', expectedSyncVersion: created.syncVersion });
  assert.equal(first.attachment?.fileId, '1MockReceipt0000000000000001');

  // The second attach was decided against the version read before the first one.
  await assert.rejects(
    client.transactions.attachReceipt(created.id, { fileId: '1MockReceipt0000000000000002', expectedSyncVersion: created.syncVersion }),
    (error: unknown) => {
      assert.ok(error instanceof FinanceApiError);
      assert.equal(error.code, 'version_conflict');
      return true;
    },
  );
  const after = await client.transactions.get(created.id);
  assert.equal(after?.attachment?.fileId, '1MockReceipt0000000000000001', 'the first attachment must survive');
});

/**
 * The same-origin case.
 *
 * With no base URL the gateway is served from the same host under /api, so the
 * request must stay RELATIVE and let fetch resolve it against the page origin.
 * A stubbed fetch cannot catch a wrong host — the stub happily accepts anything —
 * so these assertions are on the URL that was handed to fetch, not on the result.
 */
test('with no base URL the request stays relative so the browser can resolve it', async () => {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return new Response(JSON.stringify({ ok: true, data: { items: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;

  const transport = createGatewayTransport({ fetchImpl });
  await transport.read('accounts');

  // The exact bug: this used to be "http://local.invalid/api/finance/accounts",
  // which fails DNS in a browser and reads as "the service is unreachable".
  assert.equal(seen[0], '/api/finance/accounts');
  assert.doesNotMatch(seen[0], /local\.invalid/, 'must never send a request to the parse placeholder');
  assert.doesNotMatch(seen[0], /^https?:\/\//, 'a same-origin request must not carry an origin the browser cannot reach');
});

test('a same-origin read keeps its query string and stays relative', async () => {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return new Response(JSON.stringify({ ok: true, data: { items: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;

  const transport = createGatewayTransport({ fetchImpl });
  await transport.read('transactions', { page: 2, pageSize: 25 });

  assert.equal(seen[0], '/api/finance/transactions?page=2&pageSize=25');
  assert.doesNotMatch(seen[0], /local\.invalid/);
});

test('a same-origin write posts to a relative path', async () => {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return new Response(JSON.stringify({ ok: true, entity: { id: 'tx_1', amount: 10, currency: 'EUR', description: 'x', account: 'Cash', category: 'Other', scope: 'personal', verified: true, date: '2026-09-26', type: 'expense', status: 'active', syncVersion: 1 }, replayed: false }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as unknown as typeof fetch;

  const api = createFinanceApi(createGatewayTransport({ fetchImpl }));
  await api.transactions.create({ type: 'expense', amountCents: 1000, date: '2026-09-26', description: 'x', account: 'Cash', category: 'Other' });

  assert.equal(seen[0], '/api/finance/transactions');
  assert.doesNotMatch(seen[0], /local\.invalid/);
});

test('an explicit base URL is still honoured and still absolute', async () => {
  const seen: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return new Response(JSON.stringify({ ok: true, data: { items: [] } }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;

  const transport = createGatewayTransport({ baseUrl: 'https://gateway.example.com', fetchImpl });
  await transport.read('accounts');
  assert.equal(seen[0], 'https://gateway.example.com/api/finance/accounts');
});
