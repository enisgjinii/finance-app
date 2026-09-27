import test from 'node:test';
import assert from 'node:assert/strict';
import { probeFinance, readFinance, searchFinance, writeFinance } from '../../api/_lib/storage.ts';
import { loadConfig, type GatewayConfig } from '../../api/_lib/config.ts';
import { createFakePostgrest, accountFixture } from './fake-postgrest.ts';

const base = (overrides: Partial<GatewayConfig> = {}): GatewayConfig => ({
  ...loadConfig({}),
  dataBackend: 'apps-script',
  supabaseUrl: '',
  supabaseServiceRoleKey: '',
  appsScriptUrl: 'https://script.example.com/exec',
  appsScriptToken: 'apps-script-token',
  ownerEmail: 'owner@example.com',
  googleClientId: 'client-id',
  sessionSecret: 'x'.repeat(40),
  writesEnabled: true,
  isProduction: false,
  ...overrides,
});

type Seen = { url: string; body: Record<string, unknown> };

/** Records every call so the test can assert which credential went where. */
function recordingFetch(response: () => Response): { fetch: typeof fetch; seen: Seen[] } {
  const seen: Seen[] = [];
  const fetchImpl = (async (input: unknown, init: RequestInit = {}) => {
    seen.push({ url: String(input), body: init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {} });
    return response();
  }) as unknown as typeof fetch;
  return { fetch: fetchImpl, seen };
}

const appsScriptOk = (data: unknown) => () =>
  new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } });

test('the apps-script backend still reads and writes through the Sheets gateway', async () => {
  const reads = recordingFetch(appsScriptOk({ items: [{ id: 'a1', name: 'Cash', type: 'Cash', source: 'Sheet', balanceCents: 100, currency: 'EUR', includeInTotal: true, status: 'active' }] }));
  const config = base();
  const result = (await readFinance('accounts', {}, config, reads.fetch)) as { items: unknown[] };
  assert.equal(result.items.length, 1);
  assert.equal(reads.seen[0].body.action, 'getAccounts', 'the segment maps to the existing read action');
  assert.equal(reads.seen[0].body.token, 'apps-script-token');

  const writes = recordingFetch(() => new Response(JSON.stringify({ ok: true, entity: { id: 'tx_1' }, replayed: false }), { status: 200 }));
  const written = await writeFinance(
    { action: 'transactions:create', body: { type: 'income' }, actor: 'owner', source: 'web', requestId: 'req_1' },
    config,
    writes.fetch,
  );
  assert.deepEqual(written, { entity: { id: 'tx_1' }, replayed: false });
  assert.equal(writes.seen[0].body.action, 'transactions:create');
});

test('the supabase backend is used for the same call, without leaking either credential', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const supabaseConfig = base({ dataBackend: 'supabase', supabaseUrl: 'https://finance-test.supabase.co', supabaseServiceRoleKey: 'service-role-secret', appsScriptUrl: '', appsScriptToken: '' });
  const seen: { url: string; headers: Record<string, string> }[] = [];
  const spy = (async (input: unknown, init: RequestInit = {}) => {
    seen.push({ url: String(input), headers: (init.headers ?? {}) as Record<string, string> });
    return db.fetch(input as string, init);
  }) as unknown as typeof fetch;

  const result = (await readFinance('accounts', {}, supabaseConfig, spy)) as { items: { balanceCents: number }[] };
  assert.equal(result.items[0].balanceCents, 10_000);
  for (const call of seen) {
    assert.match(call.url, /^https:\/\/finance-test\.supabase\.co\//);
    assert.equal(call.headers.apikey, 'service-role-secret');
    assert.equal(call.headers.Authorization, 'Bearer service-role-secret');
  }
});

test('the apps-script token is never sent to Supabase and the service role key never to Apps Script', async () => {
  const appsScript = recordingFetch(appsScriptOk({ items: [] }));
  await readFinance('accounts', {}, base(), appsScript.fetch);
  for (const call of appsScript.seen) {
    assert.doesNotMatch(JSON.stringify(call), /service-role/);
    assert.doesNotMatch(call.url, /supabase/i);
  }

  const db = createFakePostgrest();
  const supabase = base({ dataBackend: 'supabase', supabaseUrl: 'https://finance-test.supabase.co', supabaseServiceRoleKey: 'service-role-secret' });
  const headers: Record<string, string>[] = [];
  const spy = (async (input: unknown, init: RequestInit = {}) => {
    headers.push((init.headers ?? {}) as Record<string, string>);
    return db.fetch(input as string, init);
  }) as unknown as typeof fetch;
  await readFinance('accounts', {}, supabase, spy);
  for (const header of headers) {
    assert.doesNotMatch(JSON.stringify(header), /apps-script-token/);
  }
});

test('database search is used when the backend is Supabase and skipped for Apps Script', async () => {
  const db = createFakePostgrest([
    { kind: 'client', id: 'client_1', search_text: 'acme', data: { id: 'client_1', name: 'Acme', defaultCurrency: 'EUR', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', syncVersion: 1 } } as never,
  ]);
  const supabase = base({ dataBackend: 'supabase', supabaseUrl: 'https://finance-test.supabase.co', supabaseServiceRoleKey: 'key' });
  const found = await searchFinance('acme', 20, supabase, db.fetch);
  assert.equal(found?.total, 1);
  assert.equal(found?.groups[0].kind, 'client');
  assert.equal(await searchFinance('acme', 20, base(), db.fetch), undefined, 'Apps Script keeps the gateway-side search');
});

test('the health probe reports the backend that is actually configured', async () => {
  const db = createFakePostgrest();
  const supabase = base({ dataBackend: 'supabase', supabaseUrl: 'https://finance-test.supabase.co', supabaseServiceRoleKey: 'key', appsScriptUrl: '', appsScriptToken: '' });
  assert.deepEqual(await probeFinance(supabase, db.fetch), { supabase: { reachable: true } });

  const appsScript = recordingFetch(appsScriptOk({ asOf: '2026-09-27' }));
  assert.deepEqual(await probeFinance(base(), appsScript.fetch), { appsScript: { reachable: true } });
  assert.equal(appsScript.seen[0].body.action, 'getForecastInput');

  const missing = await probeFinance(base({ appsScriptUrl: '', appsScriptToken: '' }), appsScript.fetch);
  assert.equal((missing as { appsScript: { reachable: boolean } }).appsScript.reachable, false);
});

test('an outdated Apps Script deployment is still reported as outdated', async () => {
  const fetchImpl = (async () =>
    new Response(JSON.stringify({ ok: false, action: 'getForecastInput', error: { code: 'invalid_action', message: 'Unsupported action.' } }), {
      status: 400,
    })) as unknown as typeof fetch;
  const result = (await probeFinance(base(), fetchImpl)) as { appsScript: { reachable: boolean; outdated?: boolean; missingAction?: string } };
  assert.equal(result.appsScript.reachable, true);
  assert.equal(result.appsScript.outdated, true);
  assert.equal(result.appsScript.missingAction, 'getForecastInput');
});

test('a Supabase backend does not need Apps Script credentials for normal persistence', async () => {
  const db = createFakePostgrest([accountFixture('Cash', 10_000) as never]);
  const supabaseOnly = base({ dataBackend: 'supabase', supabaseUrl: 'https://finance-test.supabase.co', supabaseServiceRoleKey: 'key', appsScriptUrl: '', appsScriptToken: '' });
  const result = (await readFinance('accounts', {}, supabaseOnly, db.fetch)) as { items: unknown[] };
  assert.equal(result.items.length, 1);
  const written = await writeFinance(
    { action: 'transactions:create', body: { type: 'income', amountCents: 1_000, currency: 'EUR', date: '2026-09-27', description: 'x', account: 'Cash', category: 'Other', scope: 'personal' }, actor: 'owner', source: 'web', requestId: 'req_1' },
    supabaseOnly,
    db.fetch,
  );
  assert.ok((written.entity as { id: string }).id);
  assert.equal(db.balance('Cash'), 11_000);
});
