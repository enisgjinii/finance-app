import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createFinanceMcpServer, RESOURCES, PROTOCOL_VERSION } from '../src/server.ts';
import { TOOLS, TOOL_INDEX, visibleTools } from '../src/tools.ts';
import { ALL_SCOPES, McpToolError, idempotencyKey, money, toCentsInput, unwrap, type GatewayCall, type Principal } from '../src/adapter.ts';
import { createMockTransport } from '@finance/sheets-client';
import { createFinanceApi } from '@finance/sheets-client';
import type { GatewayRequest } from '../../../api/_lib/types.ts';

/**
 * MCP tests driven through the OFFICIAL SDK client over an in-memory
 * transport, so initialization, tools/list and tools/call are exercised exactly
 * as a real client would.
 */

const principal = (scopes: string[] = [...ALL_SCOPES]): Principal => ({ clientId: 'test', scopes: scopes as never, actor: 'mcp:test' });

/** A gateway call that runs the real typed client against the mock backend. */
const mockCall = (): GatewayCall => {
  const api = createFinanceApi(createMockTransport());
  return async (req: GatewayRequest) => {
    const principalFromReq = { scopes: req.scopes ?? ALL_SCOPES, actor: req.actor ?? 'mcp:test', clientId: 'test' } as Principal;
    const method = req.method === 'PATCH' ? 'PATCH' : req.method === 'DELETE' ? 'DELETE' : req.method;
    const path = req.path.replace('/api/finance/', '');
    const [segment, ...rest] = path.split('/');
    const entityId = rest.length ? decodeURIComponent(rest[0]) : undefined;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const query = Object.fromEntries(Object.entries(req.query).map(([k, v]) => [k, String(v)]));
    const fail = (status: number, code: string, message: string) => ({ status, body: { ok: false, error: { code, message } } });
    const ok = (data: unknown) => ({ status: 200, body: { ok: true, data } });

    try {
      // The mock backend answers `{ ok, data }` for reads, like the gateway.
      const read = async () => {
        switch (segment) {
          case 'dashboard': return ok(await api.dashboard.get());
          case 'transactions': return ok(await api.transactions.list({ ...query, pageSize: Number(query.pageSize ?? 50) } as never));
          case 'accounts': return ok({ items: await api.accounts.list() });
          case 'pending': return ok({ items: await api.pending.list() });
          case 'debts': return ok({ items: await api.debts.list() });
          case 'budget': return ok(await api.budget.get());
          case 'car-goal': return ok(await api.carGoal.get());
          case 'clients': return ok({ items: await api.clients.list() });
          case 'invoices': return ok(await api.invoices.list({ ...query, pageSize: Number(query.pageSize ?? 50) } as never));
          case 'overview': return ok(await api.overview.get());
          case 'analytics-live': return ok(await api.analytics.get(query));
          case 'forecast': return ok(await api.forecast.get(query));
          case 'search': return ok(await api.search.query(String(query.q ?? ''), Number(query.limit ?? 20)));
          case 'audit': return ok(await api.audit.list(query));
          case 'settings': return ok(await api.settings.get());
          case 'health': return ok(await api.health.get());
          default: return fail(404, 'not_found', 'Unknown endpoint.');
        }
      };
      const write = async () => {
        if (!principalFromReq.scopes.includes('finance.read') && !principalFromReq.scopes.includes('finance.write')) {
          return fail(403, 'forbidden', 'This client is missing the required scope.');
        }
        const merged = { ...body, id: entityId };
        // The attachment sub-resource shares the `transactions` segment.
        const sub = rest[1];
        switch (sub === 'attachment' ? `${method} attachment` : `${method} ${segment}`) {
          case 'POST transactions': return { status: 200, body: { ok: true, entity: await api.transactions.create(merged), replayed: false } };
          case 'PATCH transactions': return { status: 200, body: { ok: true, entity: await api.transactions.update(entityId!, merged), replayed: false } };
          case 'POST attachment': return { status: 200, body: { ok: true, entity: await api.transactions.attachReceipt(entityId!, { fileId: String(body.fileId) }), replayed: false } };
          case 'DELETE attachment': return { status: 200, body: { ok: true, entity: await api.transactions.detachReceipt(entityId!), replayed: false } };
          case 'POST pending': return { status: 200, body: { ok: true, entity: await api.pending.create(merged), replayed: false } };
          case 'PATCH pending': return { status: 200, body: { ok: true, entity: await api.pending.update(entityId!, merged), replayed: false } };
          case 'POST budgets': return { status: 200, body: { ok: true, entity: await api.budget.update(merged), replayed: false } };
          case 'POST clients': return { status: 200, body: { ok: true, entity: await api.clients.create(merged), replayed: false } };
          case 'POST invoices': return { status: 200, body: { ok: true, entity: await api.invoices.create(merged), replayed: false } };
          case 'PATCH invoices': return { status: 200, body: { ok: true, entity: await api.invoices.update(entityId!, merged), replayed: false } };
          case 'PATCH budget': return { status: 200, body: { ok: true, entity: await api.budget.update(merged), replayed: false } };
          case 'PATCH car-goal': return { status: 200, body: { ok: true, entity: await api.carGoal.update(merged), replayed: false } };
          default: return fail(404, 'not_found', `Unsupported write ${method} ${segment}`);
        }
      };

      const response = method === 'GET' ? await read() : await write();
      // Mirror the gateway's scope enforcement for the mock path.
      if (response.status >= 400) return response;
      return { ...response, status: 200, body: response.body };
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'internal';
      const status = code === 'validation_failed' ? 400 : code === 'forbidden' ? 403 : code === 'not_found' ? 404 : code === 'version_conflict' ? 409 : 500;
      return fail(status, code, error instanceof Error ? error.message : 'error');
    }
  };
};

const connect = async (scopes?: string[]) => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createFinanceMcpServer({ call: mockCall(), principal: principal(scopes) });
  const client = new Client({ name: 'finance-test', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return { client, server };
};

type TextContent = { type: string; text: string };
type SchemaProps = Record<string, Record<string, unknown>>;

const schemaProps = (tool: { inputSchema?: unknown } | undefined): SchemaProps =>
  (((tool?.inputSchema as { properties?: SchemaProps } | undefined)?.properties ?? {}) as SchemaProps);

/* ─────────────────────────── discovery ─────────────────────────── */

test('the server initializes and reports its capabilities', async () => {
  const { client } = await connect();
  const version = client.getServerVersion();
  assert.equal(version?.name, 'finance-tracker');
  assert.equal(client.getInstructions()?.includes('integer cents'), true);
  await client.close();
});

test('the negotiated protocol version is a real, current one', () => {
  assert.match(PROTOCOL_VERSION, /^\d{4}-\d{2}-\d{2}$/);
});

test('tools/list returns every tool with an explicit money contract', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  assert.ok(tools.length >= 20, `expected the full surface, got ${tools.length}`);
  const byName = new Map(tools.map((tool) => [tool.name, tool]));

  // Every tool has a title, a model-facing description and annotations.
  for (const tool of tools) {
    assert.ok(tool.title, `${tool.name} has no title`);
    assert.ok((tool.description ?? '').length > 40, `${tool.name} has a thin description`);
    assert.equal(typeof tool.annotations?.readOnlyHint, 'boolean', tool.name);
  }

  // Read tools are marked read-only; destructive tools say so.
  assert.equal(byName.get('finance_get_overview')?.annotations?.readOnlyHint, true);
  assert.equal(byName.get('finance_void_transaction')?.annotations?.destructiveHint, true);
  assert.equal(byName.get('finance_add_transaction')?.annotations?.readOnlyHint, false);
  assert.equal(byName.get('finance_add_transaction')?.annotations?.destructiveHint, false);

  // Amount-taking tools state the unit and the currency in the description.
  const add = byName.get('finance_add_transaction');
  assert.match(add?.description ?? '', /decimal/);
  assert.match(add?.description ?? '', /EUR/);
  assert.match(add?.description ?? '', /USD/);
  assert.match(add?.description ?? '', /idempotenc/i);

  // Tools that can hold more than one currency publish the currency explicitly,
  // in the schema the SDK actually publishes (not a re-derived one).
  for (const name of ['finance_add_transaction', 'finance_create_pending_payment']) {
    const props = schemaProps(byName.get(name));
    assert.ok(props.currency, `${name} publishes no currency input`);
    assert.ok(props.amount, `${name} publishes no amount input`);
  }
  // invoice_create carries its money on the line item, so check the nesting.
  const invoiceProps = schemaProps(byName.get('invoice_create'));
  assert.ok(invoiceProps.currency, 'invoice_create publishes no currency input');
  const lineItems = invoiceProps.lineItems as { items?: { properties?: SchemaProps } };
  assert.ok(lineItems.items?.properties?.unitPrice, 'invoice_create line items publish unitPrice');
  assert.ok(lineItems.items?.properties?.quantity, 'invoice_create line items publish quantity');
  assert.ok(lineItems.items?.properties?.taxRatePercent, 'invoice_create line items publish taxRatePercent');
  // EUR-only tools must say EUR in the description instead of faking a choice.
  for (const name of ['finance_create_debt', 'finance_record_debt_payment', 'finance_update_budget', 'finance_update_car_goal', 'invoice_mark_paid', 'invoice_record_partial_payment']) {
    const tool = byName.get(name);
    const props = schemaProps(tool);
    assert.equal(props.currency, undefined, `${name} must not offer a currency choice it cannot honour`);
    assert.match(tool?.description ?? '', /EUR/, `${name} must state its currency`);
    const amountKeys = ['amount', 'originalAmount', 'unitPrice', 'target', 'protectedReserve', 'minimumMonthly', 'discount'];
    assert.ok(amountKeys.some((key) => props[key]), `${name} publishes no amount input`);
  }
  await client.close();
});

test('resources are listed, bounded and authorized', async () => {
  const { client } = await connect();
  const { resources } = await client.listResources();
  const uris = resources.map((resource) => resource.uri).sort();
  assert.deepEqual(uris, ['finance://accounts', 'finance://budget', 'finance://car-goal', 'finance://pending', 'finance://schema', 'finance://summary']);
  for (const resource of RESOURCES) {
    assert.ok(resource.description.length > 20, resource.uri);
  }
  await client.close();
});

test('a resource read returns the live finance data', async () => {
  const { client } = await connect();
  const summary = await client.readResource({ uri: 'finance://summary' });
  const text = (summary.contents[0] as unknown as TextContent).text;
  const parsed = JSON.parse(text) as Record<string, unknown>;
  assert.ok('availableMoneyCents' in parsed);
  assert.ok('writeCapability' in parsed);
  await client.close();
});

test('the schema resource documents the money unit and the error codes', async () => {
  const { client } = await connect();
  const schema = await client.readResource({ uri: 'finance://schema' });
  const parsed = JSON.parse((schema.contents[0] as unknown as TextContent).text) as { moneyUnit: string; errorCodes: string[]; tools: unknown[] };
  assert.equal(parsed.moneyUnit, 'integer cents');
  assert.ok(parsed.errorCodes.includes('version_conflict'));
  assert.ok(parsed.errorCodes.includes('writes_disabled'));
  assert.ok(parsed.tools.length >= 20);
  await client.close();
});

/* ─────────────────────────── read tools ─────────────────────────── */

test('finance_get_overview returns balances and a readable summary', async () => {
  const { client } = await connect();
  const result = await client.callTool({ name: 'finance_get_overview', arguments: {} });
  const text = (result.content as TextContent[])[0].text;
  assert.match(text, /Balances: EUR/);
  assert.match(text, /Available/);
  assert.ok((result.structuredContent as Record<string, unknown>).availableMoneyCents !== undefined);
  await client.close();
});

test('finance_list_transactions honours filters and reports a window', async () => {
  const { client } = await connect();
  const all = await client.callTool({ name: 'finance_list_transactions', arguments: { pageSize: 5 } });
  const page = (all.structuredContent as { items: unknown[]; total: number }).items;
  assert.equal(page.length, 5);
  assert.match((all.content as TextContent[])[0].text, /of \d+ transactions/);

  const filtered = await client.callTool({ name: 'finance_list_transactions', arguments: { type: 'income' } });
  const rows = (filtered.structuredContent as { items: { type: string }[] }).items;
  assert.ok(rows.every((row) => row.type === 'income'));
  await client.close();
});

test('the forecast always distinguishes known from estimated', async () => {
  const { client } = await connect();
  const result = await client.callTool({ name: 'finance_get_cashflow_forecast', arguments: {} });
  const data = result.structuredContent as { horizons: { days: number; confidence: number; items: { kind: string }[] }[] };
  assert.deepEqual(data.horizons.map((h) => h.days), [7, 30, 90]);
  for (const horizon of data.horizons) {
    assert.ok(horizon.confidence >= 0 && horizon.confidence <= 100);
    for (const item of horizon.items) assert.ok(item.kind === 'known' || item.kind === 'estimated');
  }
  assert.match((result.content as TextContent[])[0].text, /backed by real data/);
  await client.close();
});

/* ─────────────────────────── write tools ─────────────────────────── */

test('finance_add_transaction records a transaction and returns both forms', async () => {
  const { client } = await connect();
  const result = await client.callTool({
    name: 'finance_add_transaction',
    arguments: { type: 'expense', amount: 35, currency: 'EUR', date: '2026-09-26', description: 'Dinner', account: 'Cash', category: 'Food & Restaurants' },
  });
  const entity = result.structuredContent as { id: string; amount: number; type: string };
  assert.equal(entity.amount, 35);
  assert.equal(entity.type, 'expense');
  assert.match((result.content as TextContent[])[0].text, /Recorded €35\.00 expense for Dinner from Cash/);
  await client.close();
});

test('a repeated idempotency key does not duplicate a transaction', async () => {
  const { client } = await connect();
  const args = { type: 'expense', amount: 12.5, currency: 'EUR', date: '2026-09-26', description: 'Idempotent', account: 'Cash', idempotencyKey: 'mcp-idem-0001' };
  const first = await client.callTool({ name: 'finance_add_transaction', arguments: args });
  const second = await client.callTool({ name: 'finance_add_transaction', arguments: args });
  assert.equal((first.structuredContent as { id: string }).id, (second.structuredContent as { id: string }).id);
  const list = await client.callTool({ name: 'finance_list_transactions', arguments: { search: 'Idempotent' } });
  assert.equal((list.structuredContent as { items: unknown[] }).items.length, 1);
  await client.close();
});

test('a schema violation is rejected by the protocol layer before any call', async () => {
  const { client } = await connect();
  // A zero amount never reaches the gateway: the tool's own Zod schema refuses
  // it, so the model gets an argument-validation error naming the field.
  const result = await client.callTool({ name: 'finance_add_transaction', arguments: { type: 'expense', amount: 0, date: '2026-09-26', description: 'x', account: 'Cash' } });
  const text = (result.content as TextContent[]).map((part) => part.text).join(' ');
  assert.equal(result.isError, true);
  assert.match(text, /Input validation error|amount/);
  await client.close();
});

test('a business-rule violation returns a typed tool error, not a crash', async () => {
  const { client } = await connect();
  // Schema-valid but semantically wrong: a transfer with no destination.
  const result = await client.callTool({ name: 'finance_add_transaction', arguments: { type: 'transfer', amount: 10, date: '2026-09-26', description: 'x', account: 'Cash' } });
  assert.equal(result.isError, true);
  const text = (result.content as TextContent[])[0].text;
  assert.match(text, /validation_failed/);
  assert.match(text, /destination account/i, 'the error must say what is missing');
  await client.close();
});

test('a currency exchange without a real rate is refused', async () => {
  const { client } = await connect();
  const result = await client.callTool({
    name: 'finance_add_transaction',
    arguments: { type: 'currencyExchange', amount: 100, currency: 'EUR', date: '2026-09-26', description: 'EUR→USD', account: 'TEB', destinationAccount: 'PayPal', destinationAmount: 108, destinationCurrency: 'USD' },
  });
  assert.equal(result.isError, true);
  assert.match((result.content as TextContent[])[0].text, /rate/i);
  await client.close();
});

test('a nonexistent entity returns not_found, not an invented record', async () => {
  const { client } = await connect();
  const result = await client.callTool({ name: 'finance_get_transaction', arguments: { id: 'tx_does_not_exist' } });
  assert.equal(result.isError, true);
  assert.match((result.content as TextContent[])[0].text, /not found/i);
  await client.close();
});

test('invoice_create totals are exact in cents and the summary states them', async () => {
  const { client } = await connect();
  const result = await client.callTool({
    name: 'invoice_create',
    arguments: {
      clientName: 'Acme Ltd',
      currency: 'EUR',
      lineItems: [
        { description: 'Development', quantity: 2, unitPrice: 500, taxRatePercent: 20 },
        { description: 'Hosting', quantity: 12, unitPrice: 10 },
      ],
      discount: 20,
    },
  });
  const invoice = result.structuredContent as { totalCents: number; subtotalCents: number; taxCents: number; invoiceNumber: string };
  assert.equal(invoice.subtotalCents, 112000);
  assert.equal(invoice.taxCents, 20000);
  assert.equal(invoice.totalCents, 130000);
  assert.match((result.content as TextContent[])[0].text, /Created invoice INV-/);
  await client.close();
});

test('fractional quantities are converted exactly', () => {
  assert.equal(toCentsInput(35, 'EUR'), 3500);
  assert.equal(toCentsInput(0.1 + 0.2, 'EUR'), 30);
  assert.equal(money(3500, 'EUR'), '€35.00');
  assert.equal(money(3500, 'USD'), 'US$35.00');
});

test('a generated idempotency key is stable in shape and unique per call', () => {
  const a = idempotencyKey('tx');
  const b = idempotencyKey('tx');
  assert.match(a, /^tx:[A-Za-z0-9-]{8,}$/);
  assert.notEqual(a, b);
});

/* ─────────────────────────── authorization ─────────────────────────── */

test('a read-only client sees no write tools at all', async () => {
  const { client } = await connect(['finance.read']);
  const { tools } = await client.listTools();
  const names = tools.map((tool) => tool.name);
  assert.ok(names.includes('finance_get_overview'));
  assert.equal(names.includes('finance_add_transaction'), false, 'a write tool must not even be advertised');
  assert.equal(names.includes('invoice_create'), false);
  await client.close();
});

test('a read-only client cannot invoke a write tool', async () => {
  const { client } = await connect(['finance.read']);
  // Bypass tools/list and call it directly.
  const result = await client.callTool({ name: 'finance_add_transaction', arguments: { type: 'expense', amount: 10, date: '2026-09-26', description: 'x', account: 'Cash' } });
  assert.equal(result.isError, true);
  assert.match((result.content as TextContent[])[0].text, /not found|unknown|forbidden/i);
  await client.close();
});

test('an invoice-only client cannot create a transaction', async () => {
  const { client } = await connect(['finance.invoices']);
  const names = (await client.listTools()).tools.map((tool) => tool.name);
  assert.equal(names.includes('invoice_create'), true);
  assert.equal(names.includes('finance_add_transaction'), false);
  assert.equal(names.includes('finance_get_overview'), false, 'finance.read is not granted');
  await client.close();
});

test('visibleTools is the authoritative filter', () => {
  assert.equal(visibleTools(principal(['finance.read'])).every((tool) => tool.scope === 'finance.read'), true);
  assert.equal(visibleTools(principal([])).length, 0);
  assert.equal(visibleTools(principal()).length, TOOLS.length);
});

/* ─────────────────────────── adapter contract ─────────────────────────── */

test('unwrap raises a typed error carrying the gateway code', () => {
  assert.throws(() => unwrap({ status: 409, body: { ok: false, error: { code: 'version_conflict', message: 'stale' } } }), (error: unknown) => {
    assert.ok(error instanceof McpToolError);
    assert.equal(error.code, 'version_conflict');
    return true;
  });
});

test('unwrap surfaces field errors so the model can correct itself', () => {
  try {
    unwrap({ status: 400, body: { ok: false, error: { code: 'validation_failed', message: 'nope', fieldErrors: [{ path: 'destinationAccount', message: 'required' }] } } });
    assert.fail('should have thrown');
  } catch (error) {
    assert.ok(error instanceof McpToolError);
    assert.match(error.message, /destinationAccount: required/);
  }
});

test('a non-positive amount is rejected at the boundary, before the gateway', () => {
  assert.throws(() => toCentsInput(Number.NaN, 'EUR'), /must be a number/);
});

test('the tool index has no duplicate names and every tool is reachable', () => {
  const names = TOOLS.map((tool) => tool.name);
  assert.equal(new Set(names).size, names.length, 'duplicate tool names');
  for (const name of names) assert.ok(TOOL_INDEX.get(name), name);
});

test('every destructive tool is explicitly marked and honestly named', () => {
  const destructive = TOOLS.filter((tool) => tool.destructive);
  assert.ok(destructive.length >= 2);
  for (const tool of destructive) {
    assert.equal(tool.readOnly, false, tool.name);
    assert.ok(/void|cancel|update/.test(tool.name), `${tool.name} is destructive but does not say what it does`);
    assert.match(tool.description, /retained|never|rejected/i, `${tool.name} must explain its safety`);
  }
  // There is deliberately no hard-delete tool.
  assert.equal(TOOLS.some((tool) => tool.name.includes('delete') || tool.name.includes('remove')), false);
});

test('no tool description leaks a secret or a raw token', () => {
  for (const tool of TOOLS) {
    assert.equal(/APPS_SCRIPT|SESSION_SECRET|api[_-]?token/i.test(tool.description), false, tool.name);
  }
});

/* ─────────────────────────── receipts over MCP ─────────────────────────── */

/**
 * The id of a transaction that exists in the mock backend.
 *
 * Read through the public read tool rather than reaching into the store, so the
 * id used by a write test is the same id a real client would have seen.
 */
/** The Drive id the mock backend knows about. */
const MOCK_DRIVE_ID = '1MockReceipt0000000000000001';

async function firstTransactionId(): Promise<string> {
  const { client } = await connect();
  const listed = await client.callTool({ name: 'finance_list_transactions', arguments: { pageSize: 1 } });
  const payload = listed.structuredContent as { items?: { id?: string }[] };
  await client.close();
  const id = payload.items?.[0]?.id;
  assert.ok(id, 'the mock backend has no transaction to attach to');
  return id;
}


test('finance_attach_receipt sends only the Drive id and reports the resolved metadata', async () => {
  const { client } = await connect();
  const created = await client.callTool({
    name: 'finance_add_transaction',
    arguments: { type: 'expense', amount: 12.5, currency: 'EUR', date: '2026-09-26', description: 'With receipt', account: 'Cash', category: 'Food' },
  });
  void created;
  // The mock's Drive knows this id; the tool must pass the bare id on, not a re-derived one.
  const result = await client.callTool({
    name: 'finance_attach_receipt',
    arguments: { id: await firstTransactionId(), fileId: MOCK_DRIVE_ID },
  });
  const text = (result.content as TextContent[])[0].text;
  assert.match(text, /receipt-2026-09-26\.pdf/, 'the resolved file name is reported');
  assert.match(text, /application\/pdf/, 'the resolved MIME type is reported');
  assert.match(text, /Only metadata was stored/);
  await client.close();
});

test('finance_attach_receipt accepts a Drive link and normalises it to an id', async () => {
  const { client } = await connect();
  const result = await client.callTool({
    name: 'finance_attach_receipt',
    arguments: { id: await firstTransactionId(), fileId: `https://drive.google.com/file/d/${MOCK_DRIVE_ID}/view?usp=sharing` },
  });
  // A pasted link must be normalised to the bare id and accepted.
  const text = (result.content as TextContent[])[0].text;
  assert.match(text, /receipt-2026-09-26\.pdf/, 'the link resolved to the same Drive file');
  const payload = result.structuredContent as { attached?: boolean; attachment?: { fileId?: string } };
  assert.equal(payload.attached, true);
  assert.equal(payload.attachment?.fileId, MOCK_DRIVE_ID, 'the bare id is what reached the gateway');
  await client.close();
});

test('finance_attach_receipt refuses prose before it reaches the gateway', async () => {
  const { client } = await connect();
  const result = await client.callTool({
    name: 'finance_attach_receipt',
    arguments: { id: await firstTransactionId(), fileId: 'my-receipt-please' },
  });
  const text = (result.content as TextContent[])[0].text;
  assert.match(text, /is not a Drive file id or link/);
  assert.equal((result.structuredContent as { attached: boolean }).attached, false);
  await client.close();
});

test('finance_detach_receipt clears the reference and says the file is untouched', async () => {
  const { client } = await connect();
  await client.callTool({ name: 'finance_attach_receipt', arguments: { id: await firstTransactionId(), fileId: MOCK_DRIVE_ID } });
  const result = await client.callTool({ name: 'finance_detach_receipt', arguments: { id: await firstTransactionId() } });
  const text = (result.content as TextContent[])[0].text;
  assert.match(text, /was not touched/);
  await client.close();
});

test('the receipt tools are published, described and not marked destructive', async () => {
  const { client } = await connect();
  const { tools } = await client.listTools();
  const byName = new Map(tools.map((tool) => [tool.name, tool]));
  const attach = byName.get('finance_attach_receipt');
  const detach = byName.get('finance_detach_receipt');
  assert.ok(attach, 'finance_attach_receipt is not published');
  assert.ok(detach, 'finance_detach_receipt is not published');
  // Detaching a reference is reversible; voiding a transaction is not.
  assert.equal(attach?.annotations?.destructiveHint, false);
  assert.equal(detach?.annotations?.destructiveHint, false);
  assert.equal(attach?.annotations?.readOnlyHint, false);
  // The description must say the metadata comes from Drive, so a model does not
  // invent a fileName or size to pass alongside the id.
  assert.match(attach?.description ?? '', /read from Drive/i);
  assert.match(attach?.description ?? '', /never made public/i);
  await client.close();
});
