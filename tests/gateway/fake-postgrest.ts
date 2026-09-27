/**
 * An in-memory PostgREST that implements exactly the surface
 * `api/_lib/supabase.ts` uses, with the same semantics as
 * `supabase/migrations/20260927120000_finance_backend.sql`.
 *
 * This is not a mock that returns canned answers: the RPC handlers mirror the
 * PL/pgSQL line for line, including conditional updates on `sync_version`,
 * integer-cent balance effects resolved through (account, currency), the
 * idempotency claim, and full rollback when any step of a write plan fails. The
 * migration itself is verified against a real PostgreSQL 17 separately; this
 * harness is what lets the adapter's behaviour be asserted in `npm test`.
 */

export type FakeRow = {
  kind: string;
  id: string;
  data: Record<string, unknown>;
  date: string | null;
  month: string | null;
  account: string | null;
  category: string | null;
  type: string | null;
  scope: string | null;
  currency: string | null;
  status: string | null;
  entity_type: string | null;
  entity_id: string | null;
  ref: string | null;
  position: number | null;
  search_text: string;
  sort_at: string;
  sync_version: number;
  legacy: boolean;
  created_at: string;
  updated_at: string;
};

export type FakeCall = { method: string; path: string; url: string };

export type FakeDatabase = {
  fetch: typeof fetch;
  calls: FakeCall[];
  callsTo: (fragment: string) => FakeCall[];
  row: (kind: string, id: string) => FakeRow | undefined;
  rows: (kind: string) => FakeRow[];
  count: (kind: string) => number;
  data: (kind: string, id: string) => Record<string, unknown> | undefined;
  balance: (account: string, currency?: string) => number;
  setBalance: (account: string, balanceCents: number, currency?: string) => void;
  meta: Record<string, unknown>;
  seed: (...rows: Partial<FakeRow>[]) => void;
};

class PgError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const key = (kind: string, id: string): string => JSON.stringify([kind, id]);
const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
const nowIso = (): string => new Date().toISOString();

const compare = (left: unknown, right: unknown): number => {
  if (left === null || left === undefined) return right === null || right === undefined ? 0 : -1;
  if (right === null || right === undefined) return 1;
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  return String(left).localeCompare(String(right));
};

/** PostgREST `ilike` pattern → RegExp. `*` is the wildcard; `%`/`_` are escaped. */
function ilikeRegex(pattern: string): RegExp {
  let source = '';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '\\' && index + 1 < pattern.length) {
      source += pattern[index + 1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      index += 1;
      continue;
    }
    if (character === '*') {
      source += '[\\s\\S]*';
      continue;
    }
    source += character.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`, 'i');
}

function cellValue(row: FakeRow, field: string): unknown {
  if (field === 'data->>clientId') return row.data.clientId ?? null;
  return (row as unknown as Record<string, unknown>)[field] ?? null;
}

function matchesCondition(row: FakeRow, raw: string): boolean {
  const separator = raw.indexOf('.');
  if (separator < 0) return true;
  const field = raw.slice(0, separator);
  const rest = raw.slice(separator + 1);
  const value = cellValue(row, field);
  if (rest.startsWith('eq.')) return value === rest.slice(3);
  if (rest.startsWith('gte.')) return compare(value, rest.slice(4)) >= 0;
  if (rest.startsWith('lte.')) return compare(value, rest.slice(4)) <= 0;
  if (rest.startsWith('gt.')) return compare(value, rest.slice(3)) > 0;
  if (rest.startsWith('lt.')) return compare(value, rest.slice(3)) < 0;
  if (rest.startsWith('in.')) {
    const list = rest.slice(3).replace(/^\(|\)$/g, '').split(',');
    return list.includes(String(value ?? ''));
  }
  if (rest.startsWith('ilike.')) return value !== null && ilikeRegex(rest.slice(6)).test(String(value));
  if (rest.startsWith('is.null')) return value === null;
  return true;
}

function orderRows(rows: FakeRow[], order: string | null): FakeRow[] {
  if (!order) return rows;
  const clauses = order.split(',').map((clause) => {
    const [field, direction = 'asc'] = clause.split('.').map((part) => part.trim());
    return { field, direction: direction.toLowerCase() };
  });
  return rows.slice().sort((left, right) => {
    for (const clause of clauses) {
      const result = compare(cellValue(left, clause.field), cellValue(right, clause.field));
      if (result !== 0) return clause.direction === 'desc' ? -result : result;
    }
    return 0;
  });
}

const json = (body: unknown, status: number, headers: Record<string, string> = {}): Response =>
  new Response(body === null ? '' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });

export function createFakePostgrest(seed: Partial<FakeRow>[] = []): FakeDatabase {
  let rows = new Map<string, FakeRow>();
  const idempotency = new Map<string, { action: string; request_hash: string; status: string; response: unknown }>();
  const meta: Record<string, unknown> = {};
  const calls: FakeCall[] = [];

  const row = (kind: string, id: string): FakeRow | undefined => rows.get(key(kind, id));

  const insert = (payload: Partial<FakeRow> & { kind: string; id: string }): FakeRow => {
    if (rows.has(key(payload.kind, payload.id))) throw new PgError(409, '23505', 'duplicate key value violates unique constraint');
    const timestamp = nowIso();
    const created: FakeRow = {
      kind: payload.kind,
      id: payload.id,
      data: payload.data ?? {},
      date: payload.date ?? null,
      month: payload.month ?? null,
      account: payload.account ?? null,
      category: payload.category ?? null,
      type: payload.type ?? null,
      scope: payload.scope ?? null,
      currency: payload.currency ?? null,
      status: payload.status ?? null,
      entity_type: payload.entity_type ?? null,
      entity_id: payload.entity_id ?? null,
      ref: payload.ref ?? null,
      position: payload.position ?? null,
      search_text: payload.search_text ?? '',
      sort_at: payload.sort_at ?? timestamp,
      sync_version: payload.sync_version ?? 1,
      legacy: payload.legacy ?? false,
      created_at: payload.created_at ?? timestamp,
      updated_at: payload.updated_at ?? timestamp,
    };
    // JSON.stringify drops undefined, which is how the adapter says "leave the
    // column alone" (it must never erase an imported row's position).
    for (const [column, value] of Object.entries(payload)) {
      if (value !== undefined && !(column in created)) (created as unknown as Record<string, unknown>)[column] = value;
    }
    rows.set(key(created.kind, created.id), created);
    return created;
  };

  const assign = (target: FakeRow, payload: Partial<FakeRow>): void => {
    for (const [column, value] of Object.entries(payload)) {
      if (value === undefined) continue;
      (target as unknown as Record<string, unknown>)[column] = value;
    }
  };

  /** finance_write_plan(): writes first, then account balance effects. */
  const writePlan = (writes: unknown, effects: unknown): Record<string, unknown>[] => {
    const saved: Record<string, unknown>[] = [];
    for (const write of (writes ?? []) as { row: Partial<FakeRow>; mode?: string; expected_sync_version?: number | null }[]) {
      const payload = write.row ?? {};
      const kind = String(payload.kind ?? '').trim();
      const id = String(payload.id ?? '').trim();
      if (!kind || !id) throw new PgError(400, 'FF000', 'an entity kind and id are required');
      if ((write.mode ?? 'update') === 'create') {
        saved.push(insert({ ...payload, kind, id } as Partial<FakeRow> & { kind: string; id: string }).data);
        continue;
      }
      const expected = write.expected_sync_version;
      if (expected === undefined || expected === null) throw new PgError(400, 'FF005', 'expectedSyncVersion is required for this mutation.');
      const target = row(kind, id);
      if (!target || target.sync_version !== expected) {
        throw new PgError(409, 'FF001', 'This record changed since it was loaded. Refresh and try again.');
      }
      assign(target, { ...payload, updated_at: payload.updated_at ?? nowIso() } as Partial<FakeRow>);
      saved.push(target.data);
    }

    for (const effect of (effects ?? []) as { account?: string; currency?: string; delta?: unknown }[]) {
      const account = String(effect.account ?? '').trim();
      const currency = String(effect.currency ?? '').trim().toUpperCase();
      const rawDelta = String(effect.delta ?? '').trim();
      if (!account || !['EUR', 'USD'].includes(currency) || !/^-?\d+$/.test(rawDelta)) {
        throw new PgError(400, 'FF002', 'invalid account balance effect');
      }
      const delta = Number(rawDelta);
      if (delta === 0) continue;
      let target = [...rows.values()].find((candidate) => candidate.kind === 'account' && candidate.account === account && candidate.currency === currency);
      if (!target) {
        target = [...rows.values()].find(
          (candidate) =>
            candidate.kind === 'account' &&
            candidate.account?.toLowerCase() === account.toLowerCase() &&
            candidate.currency === currency,
        );
      }
      if (!target) throw new PgError(400, 'FF003', `Account ${account} (${currency}) does not exist.`);
      const balance = Math.round(Number(target.data.balanceCents ?? 0) || 0) + delta;
      target.data = { ...target.data, balanceCents: balance };
      target.sync_version += 1;
      target.updated_at = nowIso();
    }
    return saved;
  };

  const reserveInvoiceNumber = (): { prefix: string; sequence: number }[] => {
    let settings = row('settings', 'singleton');
    if (!settings) {
      settings = insert({
        kind: 'settings',
        id: 'singleton',
        data: {
          ownerName: '', ownerEmail: '', businessName: '', businessAddress: '', businessEmail: '',
          businessPhone: '', businessTaxId: '', invoicePrefix: 'INV', invoiceNextNumber: 1,
          defaultCurrency: 'EUR', defaultInvoiceDueDays: 14, defaultTaxRateBasisPoints: 0,
          accountantMonthlyCents: 0, pensionReservePercent: 0, taxReservePercent: 0,
          driveReceiptFolderId: '', locale: 'en', syncVersion: 1,
        },
        status: 'active',
      });
    }
    const stored = settings.data;
    const sequence = Math.max(1, Math.trunc(Number(stored.invoiceNextNumber) || 1));
    const prefix = String(stored.invoicePrefix ?? 'INV').trim().toUpperCase() || 'INV';
    stored.invoiceNextNumber = sequence + 1;
    settings.updated_at = nowIso();
    return [{ prefix, sequence }];
  };

  const transactionFacets = (): Record<string, string[]> => {
    const of = (field: 'account' | 'category' | 'type' | 'month'): string[] =>
      [...new Set([...rows.values()].filter((candidate) => candidate.kind === 'transaction' && candidate[field]).map((candidate) => String(candidate[field])))]
        .sort((a, b) => a.localeCompare(b));
    return { accounts: of('account'), categories: of('category'), types: of('type'), months: of('month') };
  };

  const search = (query: string, limit: number): { groups: { kind: string; items: Record<string, unknown>[] }[] } => {
    const needle = query.trim().toLowerCase();
    const take = Math.max(1, Math.min(50, limit));
    const matches = (candidate: FakeRow): boolean => candidate.search_text.toLowerCase().includes(needle);
    const group = (kind: string, items: Record<string, unknown>[]): { kind: string; items: Record<string, unknown>[] } | null =>
      items.length ? { kind, items } : null;
    const transactions = orderRows([...rows.values()].filter((candidate) => candidate.kind === 'transaction' && matches(candidate)), 'date.desc,id.desc')
      .slice(0, take)
      .map((candidate) => ({
        kind: 'transaction',
        id: candidate.id,
        title: candidate.data.description,
        subtitle: `${String(candidate.data.account ?? '')} · ${String(candidate.data.category ?? '')}`.trim(),
        amountCents: Math.round(Number(candidate.data.amount ?? 0) * 100),
        currency: candidate.currency,
        date: candidate.data.date,
      }));
    const invoices = orderRows([...rows.values()].filter((candidate) => candidate.kind === 'invoice' && matches(candidate)), 'date.desc,ref.desc')
      .slice(0, take)
      .map((candidate) => ({
        kind: 'invoice',
        id: candidate.id,
        title: candidate.data.invoiceNumber,
        subtitle: candidate.data.clientName,
        amountCents: candidate.data.remainingCents ?? 0,
        currency: candidate.currency,
        date: candidate.data.issueDate,
      }));
    const pending = orderRows([...rows.values()].filter((candidate) => candidate.kind === 'pending' && matches(candidate)), 'date.desc,id.desc')
      .slice(0, take)
      .map((candidate) => ({
        kind: 'pending',
        id: candidate.id,
        title: candidate.data.client,
        subtitle: candidate.data.note ?? null,
        amountCents: candidate.data.amountCents ?? 0,
        currency: candidate.currency,
        date: candidate.data.addedAt,
      }));
    const debts = orderRows([...rows.values()].filter((candidate) => candidate.kind === 'debt' && matches(candidate)), 'id.asc')
      .slice(0, take)
      .map((candidate) => ({
        kind: 'debt',
        id: candidate.id,
        title: candidate.data.creditor,
        subtitle: candidate.data.type,
        amountCents: candidate.data.remainingAmountCents ?? 0,
        currency: 'EUR',
      }));
    const clients = orderRows([...rows.values()].filter((candidate) => candidate.kind === 'client' && matches(candidate)), 'id.asc')
      .slice(0, take)
      .map((candidate) => ({ kind: 'client', id: candidate.id, title: candidate.data.name, subtitle: candidate.data.company ?? null }));
    return { groups: [group('transaction', transactions), group('invoice', invoices), group('pending', pending), group('debt', debts), group('client', clients)].filter(Boolean) as { kind: string; items: Record<string, unknown>[] }[] };
  };

  const fetchImpl = (async (input: unknown, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(String(input));
    const method = String(init.method ?? 'GET').toUpperCase();
    const path = url.pathname.replace('/rest/v1', '');
    const headers = (init.headers ?? {}) as Record<string, string>;
    calls.push({ method, path, url: url.toString() });

    try {
      if (path === '/rpc/finance_apply_write') {
        const body = JSON.parse(String(init.body ?? '{}')) as { p_writes?: unknown; p_effects?: unknown };
        const snapshot = clone([...rows.entries()]);
        try {
          return json(writePlan(body.p_writes, body.p_effects), 200);
        } catch (error) {
          rows = new Map(snapshot);
          throw error;
        }
      }

      if (path === '/rpc/finance_apply_idempotent_write') {
        const body = JSON.parse(String(init.body ?? '{}')) as {
          p_key?: string; p_action?: string; p_request_hash?: string; p_writes?: unknown; p_effects?: unknown; p_response?: unknown;
        };
        if (!body.p_key?.trim() || !body.p_action?.trim() || !body.p_request_hash?.trim()) {
          throw new PgError(400, 'FF000', 'invalid idempotency claim');
        }
        const existing = idempotency.get(body.p_key);
        if (existing) {
          if (existing.action !== body.p_action || existing.request_hash !== body.p_request_hash) {
            throw new PgError(409, 'FF010', 'This idempotency key was already used for a different request.');
          }
          if (existing.status === 'completed') return json({ status: 'replayed', response: existing.response }, 200);
          throw new PgError(409, 'FF011', 'This request is already in progress.');
        }
        // The claim, the writes, the effects and the stored response commit together.
        const rowSnapshot = clone([...rows.entries()]);
        const claimSnapshot = new Map(idempotency);
        try {
          writePlan(body.p_writes, body.p_effects);
          idempotency.set(body.p_key, { action: body.p_action as string, request_hash: body.p_request_hash as string, status: 'completed', response: body.p_response });
          return json({ status: 'applied', response: body.p_response }, 200);
        } catch (error) {
          rows = new Map(rowSnapshot);
          idempotency.clear();
          for (const [entryKey, value] of claimSnapshot) idempotency.set(entryKey, value);
          throw error;
        }
      }

      if (path === '/rpc/finance_reserve_invoice_number') return json(reserveInvoiceNumber(), 200);
      if (path === '/rpc/finance_transaction_facets') return json(transactionFacets(), 200);
      if (path === '/rpc/finance_search') {
        const body = JSON.parse(String(init.body ?? '{}')) as { p_query?: string; p_limit?: number };
        const needle = String(body.p_query ?? '').trim().toLowerCase();
        return json(needle ? search(needle, Number(body.p_limit ?? 20)) : { groups: [] }, 200);
      }

      if (path === '/finance_meta') {
        if (method !== 'GET') return json(null, 201);
        const wanted = url.searchParams.get('key')?.replace(/^eq\./, '');
        const payload = Object.entries(meta)
          .filter(([entryKey]) => !wanted || entryKey === wanted)
          .map(([entryKey, value]) => ({ key: entryKey, value }));
        return json(payload, 200, { 'Content-Range': `0-${Math.max(0, payload.length - 1)}/${payload.length}` });
      }

      if (path === '/finance_idempotency') {
        if (method === 'GET') {
          const wanted = url.searchParams.get('key')?.replace(/^eq\./, '');
          return json([...idempotency.entries()].filter(([entryKey]) => entryKey === wanted).map(([entryKey, value]) => ({ key: entryKey, ...value })), 200);
        }
        if (method === 'POST') return json(null, 201);
        return new Response(null, { status: 204 });
      }

      if (path === '/finance_entities') {
        if (method === 'GET') {
          const conditions: string[] = [];
          for (const [field, raw] of url.searchParams.entries()) {
            if (['select', 'order', 'limit', 'offset'].includes(field)) continue;
            if (field === 'and') {
              const inner = raw.replace(/^\(|\)$/g, '');
              conditions.push(`(${inner})`);
              continue;
            }
            conditions.push(`${field}.${raw}`);
          }
          let found = [...rows.values()];
          for (const condition of conditions) {
            const isAnd = condition.startsWith('(');
            const parts = (isAnd ? condition.slice(1, -1) : condition).split(/,(?![^(]*\))/);
            found = found.filter((candidate) => parts.every((part) => matchesCondition(candidate, part.trim())));
          }
          const ordered = orderRows(found, url.searchParams.get('order'));
          const offset = Number(url.searchParams.get('offset') ?? 0);
          const limitRaw = url.searchParams.get('limit');
          const limit = limitRaw === null ? ordered.length : Number(limitRaw);
          const page = ordered.slice(offset, limit > 0 ? offset + limit : undefined);
          const exact = String(headers.Prefer ?? '').includes('count=exact');
          const end = Math.max(0, page.length - 1);
          return json(
            page.map((candidate) => ({ data: candidate.data })),
            200,
            { 'Content-Range': `${page.length ? 0 : 0}-${page.length ? end : 0}/${exact ? ordered.length : ordered.length}` },
          );
        }
        if (method === 'POST') {
          const incoming = JSON.parse(String(init.body ?? '[]')) as Partial<FakeRow>[];
          const stored: FakeRow[] = [];
          for (const payload of incoming) {
            const existing = row(String(payload.kind), String(payload.id));
            if (existing) {
              assign(existing, payload);
              stored.push(existing);
            } else {
              stored.push(insert(payload as Partial<FakeRow> & { kind: string; id: string }));
            }
          }
          const prefer = String(headers.Prefer ?? '');
          if (prefer.includes('return=minimal')) return new Response(null, { status: 201 });
          if (prefer.includes('return=representation')) {
            return json(stored.map((candidate) => ({ kind: candidate.kind, id: candidate.id, data: candidate.data })), 201);
          }
          return new Response(null, { status: 201 });
        }
        if (method === 'PATCH' || method === 'DELETE') return new Response(null, { status: 204 });
      }

      return json({ code: '42P01', message: 'relation does not exist' }, 404);
    } catch (error) {
      if (error instanceof PgError) return json({ code: error.code, message: error.message }, error.status);
      throw error;
    }
  }) as unknown as typeof fetch;

  const database: FakeDatabase = {
    fetch: fetchImpl,
    calls,
    callsTo: (fragment: string) => calls.filter((call) => call.path.includes(fragment) || call.url.includes(fragment)),
    row,
    rows: (kind: string) => [...rows.values()].filter((candidate) => candidate.kind === kind),
    count: (kind: string) => [...rows.values()].filter((candidate) => candidate.kind === kind).length,
    data: (kind: string, id: string) => row(kind, id)?.data,
    balance: (account: string, currency = 'EUR') => Number(row('account', [...rows.values()].find((candidate) => candidate.kind === 'account' && candidate.account === account && candidate.currency === currency)?.id ?? '')?.data.balanceCents ?? 0),
    setBalance: (account: string, balanceCents: number, currency = 'EUR') => {
      const target = [...rows.values()].find((candidate) => candidate.kind === 'account' && candidate.account === account && candidate.currency === currency);
      if (!target) throw new Error(`No ${currency} account named ${account} in the fake database`);
      target.data = { ...target.data, balanceCents: balanceCents };
    },
    meta,
    seed: (...newRows: Partial<FakeRow>[]) => {
      for (const payload of newRows) {
        if (payload.kind && payload.id) rows.set(key(payload.kind, payload.id), { ...(rows.get(key(payload.kind, payload.id)) ?? ({} as FakeRow)), ...payload } as FakeRow);
      }
    },
  };

  for (const payload of seed) {
    if (payload.kind && payload.id) {
      rows.set(key(payload.kind, payload.id), {
        date: null, month: null, account: null, category: null, type: null, scope: null,
        currency: null, status: null, entity_type: null, entity_id: null, ref: null,
        position: null, search_text: '', sort_at: nowIso(), sync_version: 1, legacy: false,
        created_at: nowIso(), updated_at: nowIso(), data: {},
        ...payload,
      } as FakeRow);
    }
  }

  return database;
}

/* ─────────────────────────── fixtures ─────────────────────────── */

export const accountFixture = (name: string, balanceCents: number, currency = 'EUR', extra: Record<string, unknown> = {}): Partial<FakeRow> => ({
  kind: 'account',
  id: `acct_${currency.toLowerCase()}_${name.toLowerCase().replace(/\W+/g, '_')}`,
  account: name,
  currency,
  status: 'active',
  search_text: `${name} ${currency}`.toLowerCase(),
  data: {
    id: `acct_${currency.toLowerCase()}_${name.toLowerCase().replace(/\W+/g, '_')}`,
    name,
    type: 'Cash',
    source: 'Imported snapshot',
    balanceCents,
    currency,
    includeInTotal: true,
    status: 'active',
    ...extra,
  },
});

export const transactionFixture = (
  id: string,
  input: { date: string; account?: string; description?: string; amount: number; type: string; currency?: string; category?: string; scope?: string; status?: string; syncVersion?: number; extra?: Record<string, unknown> },
): Partial<FakeRow> => {
  const currency = input.currency ?? 'EUR';
  const data = {
    id,
    date: input.date,
    account: input.account ?? 'Cash',
    description: input.description ?? 'Test entry',
    amount: input.amount,
    currency,
    type: input.type,
    category: input.category ?? 'Other',
    scope: input.scope ?? 'personal',
    verified: true,
    status: input.status ?? 'active',
    syncVersion: input.syncVersion ?? 1,
    createdAt: `${input.date}T10:00:00.000Z`,
    updatedAt: `${input.date}T10:00:00.000Z`,
    legacy: false,
    ...(input.extra ?? {}),
  };
  return {
    kind: 'transaction',
    id,
    data,
    date: input.date,
    month: input.date.slice(0, 7),
    account: data.account as string,
    category: data.category as string,
    type: input.type,
    scope: input.scope ?? 'personal',
    currency,
    status: input.status ?? 'active',
    search_text: [data.description, data.account, data.category, input.extra?.note, input.extra?.client]
      .filter(Boolean)
      .join(' ')
      .toLowerCase(),
    sort_at: `${input.date}T10:00:00.000Z`,
    sync_version: input.syncVersion ?? 1,
  };
};
