import { createHash, randomUUID } from 'node:crypto';
import {
  addDays,
  addMonths,
  buildLineItem,
  calculateAverageMonthlyIncome,
  calculateAvailableMoney,
  calculateDebtTotal,
  calculateInvoiceTotals,
  calculateMonthlyIncome,
  calculateMonthlySpending,
  calculateNetCashflow,
  calculatePendingByCurrency,
  calculateTotalBalance,
  calculateYearToDate,
  daysBetween,
  deriveInvoiceStatus,
  formatInvoiceNumber,
  isOpenStatus,
  isRefundRecord,
  isSpendingRecord,
  monthOf,
  toCents,
  type Account,
  type AppSettings,
  type AuditEntry,
  type Budget,
  type CarGoal,
  type Client,
  type Currency,
  type Debt,
  type DebtPayment,
  type Invoice,
  type InvoiceLineItem,
  type InvoicePayment,
  type InvoiceStatus,
  type PendingPayment,
  type RecurringRule,
  type Transaction,
  type TransactionType,
} from '@finance/engine';
import { callRead, type WriteCall } from './apps-script.ts';
import { projectRow, text, type EntityKind, type EntityRow } from './entity-row.ts';
import type { GatewayConfig } from './config.ts';
import { GatewayError, gatewayError } from './types.ts';

/**
 * The Supabase/Postgres finance backend.
 *
 * This is the ONLY module that knows PostgREST exists. The gateway calls
 * `readFinance` / `writeFinance` / `searchFinance` from ./storage.ts and never
 * branches on the backend, so web, mobile and MCP keep one finance contract.
 *
 * Three invariants this file is responsible for:
 *
 *  1. Money is integer cents end to end. Amounts cross the wire as cents and are
 *     only converted to a decimal at the domain edge (`toCents` / `fromCents`),
 *     exactly like the Sheets backend.
 *  2. Every mutation is ONE database transaction. The entity write, the linked
 *     write, the account-balance effects and the audit row travel in a single
 *     `finance_apply_write` call, so a committed financial change is always
 *     audited and can never be half-applied.
 *  3. Optimistic concurrency is enforced in the database, not in Node. The write
 *     plan carries `expected_sync_version`, and a stale writer matches no row and
 *     is reported as `version_conflict` instead of overwriting newer data.
 */

type Stored = Record<string, unknown>;

/** The stored car-goal document. `syncVersion` is persisted even though the public read does not expose it. */
type CarGoalDocument = CarGoal & { syncVersion?: number; updatedAt?: string };

type BalanceEffect = { account: string; currency: Currency; delta: number };

type WriteOp = {
  row: EntityRow;
  mode: 'create' | 'update';
  /** Current syncVersion. Required for `update`; the database rejects its absence. */
  expectedSyncVersion?: number;
};

type MutationPlan = { writes: WriteOp[]; effects: BalanceEffect[] };

type Ctx = { config: GatewayConfig; fetch: typeof fetch; snapshot: ReadSnapshot };

/**
 * Per-request read cache.
 *
 * One derived dashboard request reads the same bounded snapshots several times
 * (overview, analytics-live and forecast all need accounts, pending, invoices).
 * Without this, each of those would be a separate PostgREST round trip for
 * identical data. It lives for exactly one gateway request: nothing is shared
 * between requests, so authoritative financial data is never served from a
 * process-local cache.
 */
export class ReadSnapshot {
  private readonly entries = new Map<string, Promise<unknown>>();

  read<T>(key: string, run: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) return existing as Promise<T>;
    const promise = run();
    this.entries.set(key, promise);
    return promise;
  }
}

/* ─────────────────────────── transport ─────────────────────────── */

const READ_TIMEOUT_MS = 15_000;
const WRITE_TIMEOUT_MS = 20_000;

/**
 * PostgREST SQLSTATEs → the public error vocabulary the clients already handle.
 * Mapping them here is what keeps a database failure from collapsing into a
 * generic 500 (and keeps `sheet_unavailable`, which the stale-read fallback
 * depends on, meaningful for a database timeout).
 */
const PG_ERROR: Record<string, { status: number; code: string; message?: string }> = {
  FF000: { status: 400, code: 'validation_failed', message: 'The finance write plan is invalid.' },
  FF001: { status: 409, code: 'version_conflict', message: 'This record changed since it was loaded. Refresh and try again.' },
  FF002: { status: 400, code: 'validation_failed', message: 'The account balance effect is invalid.' },
  FF003: { status: 400, code: 'validation_failed' },
  FF005: { status: 400, code: 'validation_failed', message: 'expectedSyncVersion is required for this mutation.' },
  FF010: { status: 409, code: 'duplicate_request', message: 'This idempotency key was already used for a different request.' },
  FF011: { status: 409, code: 'duplicate_request', message: 'This request is already in progress.' },
  '23505': { status: 409, code: 'duplicate_request', message: 'That record already exists.' },
  '23503': { status: 400, code: 'validation_failed' },
  '23514': { status: 400, code: 'validation_failed' },
  '22P02': { status: 400, code: 'validation_failed' },
  '42P01': { status: 502, code: 'sheet_unavailable', message: 'The Supabase schema is missing. Apply supabase/migrations first.' },
  '42883': { status: 502, code: 'sheet_unavailable', message: 'The Supabase functions are missing. Apply supabase/migrations first.' },
  '42501': { status: 503, code: 'config_missing', message: 'Supabase rejected the server credentials for this request.' },
};

function jsonHeaders(config: GatewayConfig, extra: Record<string, string> = {}): Record<string, string> {
  return {
    apikey: config.supabaseServiceRoleKey,
    Authorization: `Bearer ${config.supabaseServiceRoleKey}`,
    Accept: 'application/json',
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function request<T>(
  config: GatewayConfig,
  path: string,
  init: RequestInit = {},
  fetchImpl: typeof fetch = fetch,
  timeoutMs: number = READ_TIMEOUT_MS,
): Promise<{ data: T; total?: number }> {
  const controller = AbortSignal.timeout(timeoutMs);
  let response: Response;
  try {
    response = await fetchImpl(`${config.supabaseUrl}${path}`, {
      ...init,
      signal: init.signal ?? controller,
      headers: jsonHeaders(config, (init.headers as Record<string, string> | undefined) ?? {}),
    });
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : '';
    const timedOut = name === 'TimeoutError' || name === 'AbortError';
    throw gatewayError(
      timedOut ? 504 : 502,
      timedOut ? 'upstream_timeout' : 'sheet_unavailable',
      timedOut ? 'The finance database did not respond in time.' : 'The finance database could not be reached.',
    );
  }

  // A 204 (or any empty body) must not be turned into a JSON parse error: the
  // fake-PostgREST and real PostgREST both answer a minimal write with no body.
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw gatewayError(502, 'invalid_response', 'The finance database returned a non-JSON response.');
    }
  }

  if (!response.ok) {
    const body = (payload ?? {}) as { code?: string; message?: string; details?: string };
    const mapped = body.code ? PG_ERROR[body.code] : undefined;
    if (mapped) {
      // Our own exception text is safe to surface (it names a field or an account);
      // anything else stays generic so no internal SQL detail reaches a client.
      const ownMessage = body.code?.startsWith('FF') ? body.message : undefined;
      throw gatewayError(mapped.status, mapped.code, ownMessage ?? mapped.message ?? 'The finance database rejected the request.');
    }
    if (response.status === 404) throw gatewayError(404, 'not_found', 'The requested finance record was not found.');
    if (response.status === 409) throw gatewayError(409, 'duplicate_request', 'The request conflicts with an existing record.');
    throw gatewayError(502, 'sheet_unavailable', `The finance database request failed (HTTP ${response.status}).`);
  }

  const contentRange = response.headers.get('content-range');
  const total = contentRange && contentRange.includes('/') ? Number(contentRange.slice(contentRange.indexOf('/') + 1)) : Number.NaN;
  return { data: payload as T, total: Number.isFinite(total) ? total : undefined };
}

function qs(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined) continue;
    search.set(key, String(value));
  }
  return search.toString();
}

/* ─────────────────────────── value helpers ─────────────────────────── */

const CREATABLE_TYPES: TransactionType[] = ['income', 'expense', 'transfer', 'refund', 'currencyExchange'];
const FREQUENCIES = ['weekly', 'monthly', 'quarterly', 'yearly'];
const ALLOWED_MIME: Record<string, string[]> = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
};
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const SETTING_KEYS = [
  'ownerName', 'ownerEmail', 'businessName', 'businessAddress', 'businessEmail', 'businessPhone',
  'businessTaxId', 'invoicePrefix', 'invoiceNextNumber', 'defaultCurrency', 'defaultInvoiceDueDays',
  'defaultTaxRateBasisPoints', 'accountantMonthlyCents', 'pensionReservePercent', 'taxReservePercent',
  'driveReceiptFolderId', 'locale',
] as const;

const newId = (prefix: string): string => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 20)}`;
const today = (): string => new Date().toISOString().slice(0, 10);
const nowIso = (): string => new Date().toISOString();
const clean = <T>(value: T | null | undefined): T | undefined => (value === null || value === undefined || value === '' ? undefined : value);
const fold = (value: unknown): string => String(value ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLowerCase();

/** Integer cents, rounded and clamped exactly like libClampCents_. */
const clampCents = (value: unknown): number => {
  const n = Math.round(Number(value) || 0);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-100_000_000_000, Math.min(100_000_000_000, n));
};

/** Cents → the decimal amount the domain type uses. Never the other way round. */
const fromCents = (cents: unknown): number => clampCents(cents) / 100;

const clampInt = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = parseInt(String(value ?? ''), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
};

const isIsoDate = (value: unknown): boolean => {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value.trim());
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
};

const currency = (value: unknown): Currency => (String(value) === 'USD' ? 'USD' : 'EUR');

const previousMonth = (month: string): string => addMonths(`${month}-01`, -1).slice(0, 7);

/** Key-sorted JSON, so a retry that reorders the body is still the same request. */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Stored)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(',')}}`;
}


const createOp = (kind: EntityKind, data: Stored): WriteOp => ({ row: projectRow(kind, data), mode: 'create' });

/** A singleton document is created on first write and updated afterwards. */
const singletonOp = (kind: EntityKind, data: Stored, existing: Stored | null, expectedSyncVersion: number): WriteOp =>
  existing ? updateOp(kind, data, expectedSyncVersion) : createOp(kind, data);

/**
 * A conditional update.
 *
 * `expectedSyncVersion` is the version that was READ, never the version being
 * written: the database matches the row on it, so two writers that both read
 * version 7 can never both commit version 8.
 */
const updateOp = (kind: EntityKind, data: Stored, expectedSyncVersion: number): WriteOp => ({
  row: projectRow(kind, data),
  mode: 'update',
  expectedSyncVersion,
});

/* ─────────────────────────── reads ─────────────────────────── */

type ListOptions = {
  order?: string;
  limit?: number;
  offset?: number;
  filters?: Record<string, string>;
  count?: boolean;
};

async function listRows(kind: EntityKind, ctx: Ctx, options: ListOptions = {}): Promise<{ rows: EntityRow[]; total?: number }> {
  const params: Record<string, string | number | undefined> = {
    select: 'data',
    kind: `eq.${kind}`,
    order: options.order ?? 'sort_at.desc',
    limit: options.limit,
    offset: options.offset,
    ...(options.filters ?? {}),
  };
  const headers: Record<string, string> = options.count ? { Prefer: 'count=exact' } : {};
  const result = await request<EntityRow[]>(ctx.config, `/rest/v1/finance_entities?${qs(params)}`, { method: 'GET', headers }, ctx.fetch);
  return { rows: Array.isArray(result.data) ? result.data : [], total: result.total };
}

async function getEntity<T extends Stored>(kind: EntityKind, entityId: string, ctx: Ctx): Promise<T | null> {
  const result = await request<EntityRow[]>(
    ctx.config,
    `/rest/v1/finance_entities?${qs({ select: 'data', kind: `eq.${kind}`, id: `eq.${entityId}`, limit: 1 })}`,
    { method: 'GET' },
    ctx.fetch,
  );
  const row = Array.isArray(result.data) ? result.data[0] : undefined;
  return row?.data ? (row.data as T) : null;
}

/** Every row of a small collection, page by page. */
async function allEntities<T extends Stored>(kind: EntityKind, ctx: Ctx, order: string): Promise<T[]> {
  const out: T[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { rows } = await listRows(kind, ctx, { order, limit: pageSize, offset });
    out.push(...(rows.map((row) => row.data as T)));
    if (rows.length < pageSize) break;
  }
  return out;
}

/** Sheet-order kinds keep the imported row order; new rows sort last. */
const SHEET_ORDER = 'position.asc,created_at.asc';

const accounts = (ctx: Ctx): Promise<Account[]> =>
  ctx.snapshot.read('accounts', () => allEntities<Account>('account', ctx, SHEET_ORDER));

const pendingPayments = (ctx: Ctx): Promise<PendingPayment[]> =>
  ctx.snapshot.read('pending', () => allEntities<PendingPayment>('pending', ctx, SHEET_ORDER));

const debts = (ctx: Ctx): Promise<Debt[]> =>
  ctx.snapshot.read('debts', () => allEntities<Debt>('debt', ctx, SHEET_ORDER));

const clients = (ctx: Ctx): Promise<Client[]> =>
  ctx.snapshot.read('clients', () => allEntities<Client>('client', ctx, SHEET_ORDER));

const recurringRules = (ctx: Ctx): Promise<RecurringRule[]> =>
  ctx.snapshot.read('recurring', () => allEntities<RecurringRule>('recurring', ctx, SHEET_ORDER));

const carGoal = (ctx: Ctx): Promise<CarGoalDocument> =>
  ctx.snapshot.read('car-goal', async () => {
    const stored = await getEntity<CarGoalDocument>('car-goal', 'singleton', ctx);
    return { ...(stored ?? { currentCents: 0, targetCents: 0, minimumMonthlyCents: 0 }), syncVersion: Number(stored?.syncVersion ?? 1) || 1 };
  });

/**
 * A bounded window of the ledger, in index order.
 *
 * The dashboard and analytics figures only ever look back six months (the
 * six-month income average is the widest window), so a date-bounded read keeps
 * the payload small and the plan on the `(kind, date)` index instead of pulling
 * the whole history into Node.
 */
function transactionWindow(month: string, ctx: Ctx, months = 6): Promise<Transaction[]> {
  const from = addMonths(`${month}-01`, -(months - 1));
  return ctx.snapshot.read(`transactions:${from}:${months}`, () => listWindow(from, ctx));
}

async function listWindow(fromMonth: string, ctx: Ctx): Promise<Transaction[]> {
  const out: Transaction[] = [];
  const pageSize = 1000;
  for (let offset = 0; ; offset += pageSize) {
    const { rows } = await listRows('transaction', ctx, {
      order: 'date.desc,id.desc',
      limit: pageSize,
      offset,
      filters: { date: `gte.${fromMonth}-01` },
    });
    out.push(...(rows.map((row) => row.data as unknown as Transaction)));
    if (rows.length < pageSize) break;
  }
  return out;
}

/** Spending for one month and one set of categories, filtered in the database. */
async function monthCategorySpending(month: string, categories: string[], ctx: Ctx): Promise<Map<string, number>> {
  const spending = new Map<string, number>();
  if (!categories.length) return spending;
  const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const { rows } = await listRows('transaction', ctx, {
    order: 'date.desc',
    limit: 1000,
    filters: {
      and: `(date.gte.${month}-01,date.lte.${month}-${String(lastDay).padStart(2, '0')})`,
      currency: 'eq.EUR',
      category: `in.(${categories.join(',')})`,
    },
  });
  for (const row of rows) {
    const transaction = row.data as unknown as Transaction;
    if (isSpendingRecord(transaction)) spending.set(transaction.category, (spending.get(transaction.category) ?? 0) + toCents(transaction.amount));
    if (isRefundRecord(transaction)) spending.set(transaction.category, (spending.get(transaction.category) ?? 0) - toCents(transaction.amount));
  }
  return spending;
}

/* ─────────────────────────── settings ─────────────────────────── */

const SETTINGS_DEFAULTS: AppSettings = {
  ownerName: '', ownerEmail: '', businessName: '', businessAddress: '', businessEmail: '',
  businessPhone: '', businessTaxId: '', invoicePrefix: 'INV', invoiceNextNumber: 1,
  defaultCurrency: 'EUR', defaultInvoiceDueDays: 14, defaultTaxRateBasisPoints: 0,
  accountantMonthlyCents: 0, pensionReservePercent: 0, taxReservePercent: 0,
  driveReceiptFolderId: '', locale: 'en', syncVersion: 1,
};

/**
 * Merge the stored document over the defaults and clamp it, exactly like
 * getSettings_ does over the settings sheet. A partially populated row must
 * still yield a complete, valid settings object.
 */
function normalizeSettings(stored: Partial<AppSettings> | null): AppSettings {
  const source = { ...SETTINGS_DEFAULTS, ...(stored ?? {}) } as Stored;
  return {
    ownerName: String(source.ownerName ?? ''),
    ownerEmail: String(source.ownerEmail ?? ''),
    businessName: String(source.businessName ?? ''),
    businessAddress: String(source.businessAddress ?? ''),
    businessEmail: String(source.businessEmail ?? ''),
    businessPhone: String(source.businessPhone ?? ''),
    businessTaxId: String(source.businessTaxId ?? ''),
    invoicePrefix: String(source.invoicePrefix ?? 'INV'),
    invoiceNextNumber: clampInt(source.invoiceNextNumber, 1, 1_000_000_000, 1),
    defaultCurrency: currency(source.defaultCurrency),
    defaultInvoiceDueDays: clampInt(source.defaultInvoiceDueDays, 0, 365, 14),
    defaultTaxRateBasisPoints: clampInt(source.defaultTaxRateBasisPoints, 0, 10_000, 0),
    accountantMonthlyCents: clampCents(source.accountantMonthlyCents),
    pensionReservePercent: Number(source.pensionReservePercent) || 0,
    taxReservePercent: Number(source.taxReservePercent) || 0,
    driveReceiptFolderId: String(source.driveReceiptFolderId ?? ''),
    locale: fold(source.locale) === 'sq' ? 'sq' : 'en',
    ...(source.updatedAt ? { updatedAt: String(source.updatedAt) } : {}),
    syncVersion: Math.max(1, Math.trunc(Number(source.syncVersion)) || 1),
  };
}

const settings = (ctx: Ctx): Promise<AppSettings> =>
  ctx.snapshot.read('settings', async () => normalizeSettings(await getEntity<AppSettings>('settings', 'singleton', ctx)));

/* ─────────────────────────── budget ─────────────────────────── */

async function budgetRead(ctx: Ctx): Promise<Budget> {
  const stored = (await getEntity<Budget>('budget', 'singleton', ctx)) ?? {
    month: today().slice(0, 7),
    protectedReserveCents: 0,
    categories: [],
    syncVersion: 1,
  };
  // The budget always reports the CURRENT month: a limit set last month does not
  // silently become this month's budget. Categories and limits are persisted,
  // spending is always recomputed from the ledger.
  const month = today().slice(0, 7);
  const names = (stored.categories ?? []).map((category) => category.name);
  const spending = await monthCategorySpending(month, names, ctx);
  return {
    month,
    protectedReserveCents: clampCents(stored.protectedReserveCents),
    categories: (stored.categories ?? []).map((category) => ({
      name: category.name,
      limitCents: clampCents(category.limitCents),
      spentCents: spending.get(category.name) ?? 0,
    })),
    syncVersion: Math.max(1, Math.trunc(Number(stored.syncVersion)) || 1),
    ...(stored.updatedAt ? { updatedAt: stored.updatedAt } : {}),
    ...(stored.updatedBy ? { updatedBy: stored.updatedBy } : {}),
  };
}

const budgetDocument = (ctx: Ctx): Promise<Budget> =>
  ctx.snapshot.read('budget:document', async () =>
    ((await getEntity<Budget>('budget', 'singleton', ctx)) ?? {
      month: today().slice(0, 7),
      protectedReserveCents: 0,
      categories: [],
      syncVersion: 1,
    }));

/* ─────────────────────────── audit ─────────────────────────── */

type AuditInput = Omit<AuditEntry, 'id' | 'at'> & { at?: string };

/**
 * The audit row travels in the same database transaction as the change it
 * describes, so a committed mutation can never be unaudited.
 */
function auditOp(call: WriteCall, input: AuditInput): WriteOp {
  const entry: AuditEntry = {
    id: newId('aud'),
    at: input.at ?? nowIso(),
    entityType: input.entityType,
    entityId: input.entityId,
    action: input.action,
    actor: input.actor,
    source: input.source,
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    ...(input.previousSyncVersion === undefined ? {} : { previousSyncVersion: input.previousSyncVersion }),
    ...(input.newSyncVersion === undefined ? {} : { newSyncVersion: input.newSyncVersion }),
    ...(input.summary ? { summary: input.summary.slice(0, 200) } : {}),
  };
  return createOp('audit', entry as unknown as Stored);
}

const auditMeta = (call: WriteCall) => ({
  actor: call.actor,
  source: call.source,
  requestId: call.requestId,
  idempotencyKey: String(call.body.idempotencyKey ?? '') || undefined,
});

/* ─────────────────────────── writes ─────────────────────────── */

async function applyWrite(plan: MutationPlan, ctx: Ctx): Promise<unknown[]> {
  const result = await request<Stored[]>(
    ctx.config,
    '/rest/v1/rpc/finance_apply_write',
    {
      method: 'POST',
      body: JSON.stringify({
        p_writes: plan.writes.map((op) => ({ row: op.row, mode: op.mode, expected_sync_version: op.expectedSyncVersion ?? null })),
        p_effects: plan.effects,
      }),
    },
    ctx.fetch,
    WRITE_TIMEOUT_MS,
  );
  return Array.isArray(result.data) ? result.data : [];
}

/**
 * Commit one mutation.
 *
 * With an idempotency key the claim, the writes, the balance effects, the audit
 * row and the stored response are a single database transaction, so a retry
 * either replays the previous response or executes the effects exactly once.
 * Without a key the write still runs as one atomic plan — the public contract
 * documents that an unkeyed retry creates a second record.
 */
async function commit(call: WriteCall, plan: MutationPlan, response: unknown, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  // Normalised through JSON so a live response and a replayed one are the same
  // document: the replay comes back from JSONB, and the client compares them.
  const entity = JSON.parse(JSON.stringify(response ?? null)) as unknown;
  const key = String(call.body.idempotencyKey ?? '').trim();
  if (!key) {
    await applyWrite(plan, ctx);
    return { entity, replayed: false };
  }
  const bodyForHash = { ...call.body };
  delete bodyForHash.idempotencyKey;
  const requestHash = createHash('sha256').update(stableStringify(bodyForHash)).digest('hex');
  const result = await request<{ status: string; response: unknown }>(
    ctx.config,
    '/rest/v1/rpc/finance_apply_idempotent_write',
    {
      method: 'POST',
      body: JSON.stringify({
        p_key: key,
        p_action: call.action,
        p_request_hash: requestHash,
        p_writes: plan.writes.map((op) => ({ row: op.row, mode: op.mode, expected_sync_version: op.expectedSyncVersion ?? null })),
        p_effects: plan.effects,
        p_response: entity ?? {},
      }),
    },
    ctx.fetch,
    WRITE_TIMEOUT_MS,
  );
  if (result.data?.status === 'replayed') return { entity: result.data.response, replayed: true };
  return { entity, replayed: false };
}

/* ─────────────────────────── shared write guards ─────────────────────────── */

function requireText(value: unknown, message: string): string {
  const raw = String(value ?? '').trim();
  if (!raw) throw gatewayError(400, 'validation_failed', message);
  return raw;
}

function requirePositiveCents(value: unknown, message: string): number {
  const cents = clampCents(value);
  if (!(cents > 0)) throw gatewayError(400, 'validation_failed', message);
  return cents;
}

function assertVersion(expected: unknown, current: number | undefined): number {
  const actual = Math.max(1, Math.trunc(Number(current ?? 1)) || 1);
  if (expected === undefined || expected === null || expected === '') {
    throw gatewayError(400, 'validation_failed', 'expectedSyncVersion is required for this mutation.');
  }
  if (Number(expected) !== actual) {
    throw gatewayError(409, 'version_conflict', 'This record changed since it was loaded. Refresh and try again.');
  }
  return actual;
}

/** Only app-created rows are editable; imported Sheet history stays read-only. */
function assertAppRecord(record: { legacy?: boolean } | null, noun: string): void {
  if (!record) throw gatewayError(404, 'not_found', `${noun} not found.`);
  if (record.legacy) throw gatewayError(404, 'not_found', `Only app-created ${noun.toLowerCase()} can be changed.`);
}

function assertAttachment(attachment: unknown): void {
  if (!attachment || typeof attachment !== 'object') return;
  const ref = attachment as { mimeType?: string; fileName?: string; size?: number };
  const mime = String(ref.mimeType ?? '').trim().toLowerCase();
  const extensions = ALLOWED_MIME[mime];
  if (!extensions) throw gatewayError(415, 'unsupported_file_type', 'Unsupported attachment type.');
  const extension = String(ref.fileName ?? '').toLowerCase().split('.').pop() ?? '';
  if (!extensions.includes(extension)) throw gatewayError(415, 'unsupported_file_type', 'Unsupported attachment type.');
  const size = Number(ref.size);
  if (!Number.isFinite(size) || size <= 0) throw gatewayError(400, 'validation_failed', 'The attachment size is invalid.');
  if (size > MAX_ATTACHMENT_BYTES) throw gatewayError(413, 'upload_too_large', 'The attachment is too large.');
}

/* ─────────────────────────── transactions ─────────────────────────── */

type TransactionEffect = BalanceEffect;

/**
 * The balance effect a stored transaction has on its accounts.
 *
 * `multiplier` is -1 to reverse the previous effect and +1 to apply the new one,
 * which is what makes an update or a void a delta rather than a second posting.
 */
function transactionEffects(transaction: Transaction | null, multiplier: number): TransactionEffect[] {
  if (!transaction) return [];
  if (transaction.status && transaction.status !== 'active') return [];
  const amount = toCents(transaction.amount) * multiplier;
  switch (transaction.type) {
    case 'income':
    case 'refund':
      return [{ account: transaction.account, currency: transaction.currency, delta: amount }];
    case 'expense':
      return [{ account: transaction.account, currency: transaction.currency, delta: -amount }];
    case 'transfer':
      return [
        { account: transaction.account, currency: transaction.currency, delta: -amount },
        ...(transaction.destinationAccount
          ? [{ account: transaction.destinationAccount, currency: transaction.currency, delta: amount }]
          : []),
      ];
    case 'currencyExchange':
      return [
        { account: transaction.account, currency: transaction.currency, delta: -amount },
        ...(transaction.destinationAccount && transaction.destinationCurrency && transaction.destinationAmount !== undefined
          ? [{ account: transaction.destinationAccount, currency: transaction.destinationCurrency, delta: toCents(transaction.destinationAmount) * multiplier }]
          : []),
      ];
    default:
      return [];
  }
}

/** Net delta per account: reverse the old effect, apply the new one, then apply once. */
function netEffects(previous: Transaction | null, next: Transaction | null): TransactionEffect[] {
  const merged = new Map<string, TransactionEffect>();
  for (const effect of [...transactionEffects(previous, -1), ...transactionEffects(next, 1)]) {
    const key = JSON.stringify([effect.currency, fold(effect.account)]);
    const current = merged.get(key) ?? { account: effect.account, currency: effect.currency, delta: 0 };
    current.delta += effect.delta;
    merged.set(key, current);
  }
  return [...merged.values()].filter((effect) => effect.delta !== 0);
}

function assertTransactionShape(row: { type?: string } & Stored, destinationCents: number): void {
  if (row.type === 'transfer') {
    const destination = String(row.destinationAccount ?? '').trim();
    if (!destination) throw gatewayError(400, 'validation_failed', 'A transfer needs a destination account.');
    if (fold(destination) === fold(row.account)) throw gatewayError(400, 'validation_failed', 'Source and destination accounts must differ.');
  }
  if (row.type === 'currencyExchange') {
    if (!String(row.destinationAccount ?? '').trim()) throw gatewayError(400, 'validation_failed', 'A currency exchange needs a destination account.');
    if (!(clampCents(destinationCents) > 0)) throw gatewayError(400, 'validation_failed', 'A currency exchange needs the amount actually received.');
    if (!row.destinationCurrency) throw gatewayError(400, 'validation_failed', 'A currency exchange needs the destination currency.');
    if (row.destinationCurrency === row.currency) throw gatewayError(400, 'validation_failed', 'A currency exchange must change currency.');
    const rate = Number(row.appliedRate);
    if (!Number.isFinite(rate) || rate <= 0) throw gatewayError(400, 'validation_failed', 'A currency exchange needs the rate you actually got.');
  }
}

type LinkedTransaction = { op: WriteOp; entity: Transaction; effects: TransactionEffect[] };

function buildTransaction(call: WriteCall, body: Stored, overrides: Partial<Transaction> = {}): Transaction {  const timestamp = nowIso();
  const transaction = {
    id: newId('tx'),
    date: String(body.date),
    account: requireText(body.account, 'An account is required.'),
    description: requireText(body.description, 'A description is required.'),
    amount: fromCents(requirePositiveCents(body.amountCents, 'Amount must be greater than zero.')),
    currency: currency(body.currency),
    type: body.type as TransactionType,
    category: String(body.category ?? 'Other'),
    scope: (body.scope ?? 'personal') as Transaction['scope'],
    verified: true,
    note: clean(String(body.note ?? '')),
    status: 'active',
    syncVersion: 1,
    createdAt: timestamp,
    updatedAt: timestamp,
    source: call.source as Transaction['source'],
    createdBy: call.actor,
    updatedBy: call.actor,
    destinationAccount: clean(String(body.destinationAccount ?? '')),
    destinationAmount: body.destinationAmountCents === undefined ? undefined : fromCents(body.destinationAmountCents),
    destinationCurrency: clean(body.destinationCurrency as Currency | undefined),
    appliedRate: body.appliedRate === undefined ? undefined : Number(body.appliedRate),
    client: clean(String(body.client ?? '')),
    project: clean(String(body.project ?? '')),
    attachment: body.attachment as Transaction['attachment'],
    legacy: false,
    ...overrides,
  } as Transaction;
  return transaction;
}

/**
 * A transaction created as a side effect of settling a pending payment, a debt
 * payment or an invoice. Its row, its balance effects and its audit entry are
 * committed with the parent record, so the link can never exist on one side only.
 */
function linkedTransaction(call: WriteCall, body: Stored): LinkedTransaction {
  const entity = buildTransaction(call, body);
  assertTransactionShape(entity as unknown as Stored, clampCents(body.destinationAmountCents));
  return { op: createOp('transaction', entity as unknown as Stored), entity, effects: transactionEffects(entity, 1) };
}

async function transactionWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'transactions:create') {
    if (!CREATABLE_TYPES.includes(String(body.type) as TransactionType)) {
      throw gatewayError(400, 'validation_failed', 'Unsupported transaction type.');
    }
    if (!isIsoDate(String(body.date))) throw gatewayError(400, 'validation_failed', 'A valid date is required.');
    assertAttachment(body.attachment);
    const entity = buildTransaction(call, body);
    assertTransactionShape(entity as unknown as Stored, clampCents(body.destinationAmountCents));
    return commit(
      call,
      {
        writes: [
          createOp('transaction', entity as unknown as Stored),
          auditOp(call, { ...meta, entityType: 'transaction', entityId: entity.id, action: 'create', newSyncVersion: 1 }),
        ],
        effects: transactionEffects(entity, 1),
      },
      entity,
      ctx,
    );
  }

  const entityId = String(body.id ?? '');
  const current = await getEntity<Transaction>('transaction', entityId, ctx);
  assertAppRecord(current, 'Transaction');
  const existing = current as Transaction;
  const expected = assertVersion(body.expectedSyncVersion, existing.syncVersion);

  if (call.action === 'transactions:void') {
    if (existing.status === 'void') return { entity: existing, replayed: false };
    const next: Transaction = {
      ...existing,
      status: 'void',
      note: body.reason ? `${existing.note ? `${existing.note} · ` : ''}voided: ${String(body.reason)}` : existing.note,
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    return commit(
      call,
      {
        writes: [
          updateOp('transaction', next as unknown as Stored, expected),
          auditOp(call, {
            ...meta,
            entityType: 'transaction',
            entityId,
            action: 'void',
            previousSyncVersion: expected,
            newSyncVersion: next.syncVersion,
            summary: body.reason ? String(body.reason) : '',
          }),
        ],
        // A voided row contributes nothing, so the reversal is the whole old effect.
        effects: transactionEffects(existing, -1),
      },
      next,
      ctx,
    );
  }

  if (call.action === 'transactions:attach') {
    if (!ctx.config.appsScriptUrl || !ctx.config.appsScriptToken) {
      throw gatewayError(503, 'config_missing', 'APPS_SCRIPT_URL and APPS_SCRIPT_API_TOKEN are required to resolve Drive receipt metadata.');
    }
    // Name, MIME type and size always come from Drive, never from the request.
    const attachment = (await callRead('getDriveFileMetadata', { fileId: String(body.fileId ?? '') }, ctx.config, ctx.fetch)) as Transaction['attachment'];
    assertAttachment(attachment);
    const next: Transaction = { ...existing, attachment, syncVersion: expected + 1, updatedAt: nowIso(), updatedBy: call.actor };
    return commit(
      call,
      {
        writes: [
          updateOp('transaction', next as unknown as Stored, expected),
          auditOp(call, { ...meta, entityType: 'transaction', entityId, action: 'attach_receipt', newSyncVersion: next.syncVersion }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (call.action === 'transactions:detach') {
    const next: Transaction = { ...existing, attachment: undefined, syncVersion: expected + 1, updatedAt: nowIso(), updatedBy: call.actor };
    return commit(
      call,
      {
        writes: [
          updateOp('transaction', next as unknown as Stored, expected),
          auditOp(call, { ...meta, entityType: 'transaction', entityId, action: 'detach_receipt', newSyncVersion: next.syncVersion }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (existing.status !== 'active') throw gatewayError(400, 'validation_failed', 'A voided transaction cannot be edited.');
  if (body.attachment !== undefined) assertAttachment(body.attachment);
  const next: Transaction = {
    ...existing,
    ...(body.date !== undefined ? { date: String(body.date) } : {}),
    ...(body.account !== undefined ? { account: requireText(body.account, 'An account is required.') } : {}),
    ...(body.description !== undefined ? { description: requireText(body.description, 'A description is required.') } : {}),
    ...(body.amountCents !== undefined ? { amount: fromCents(requirePositiveCents(body.amountCents, 'Amount must be greater than zero.')) } : {}),
    ...(body.category !== undefined ? { category: String(body.category) } : {}),
    ...(body.scope !== undefined ? { scope: body.scope as Transaction['scope'] } : {}),
    ...(body.note !== undefined ? { note: clean(String(body.note)) } : {}),
    ...(body.client !== undefined ? { client: clean(String(body.client)) } : {}),
    ...(body.project !== undefined ? { project: clean(String(body.project)) } : {}),
    ...(body.destinationAccount !== undefined ? { destinationAccount: clean(String(body.destinationAccount)) } : {}),
    ...(body.destinationAmountCents !== undefined ? { destinationAmount: fromCents(body.destinationAmountCents) } : {}),
    ...(body.destinationCurrency !== undefined ? { destinationCurrency: body.destinationCurrency as Currency } : {}),
    ...(body.appliedRate !== undefined ? { appliedRate: Number(body.appliedRate) } : {}),
    ...(body.attachment !== undefined ? { attachment: body.attachment as Transaction['attachment'] } : {}),
    syncVersion: expected + 1,
    updatedAt: nowIso(),
    updatedBy: call.actor,
  };
  // Validate the row as it will be stored: a rename can turn a transfer into a
  // self-transfer, or an exchange into a same-currency no-op.
  assertTransactionShape(next as unknown as Stored, Math.round((next.destinationAmount ?? 0) * 100));

  return commit(
    call,
    {
      writes: [
        updateOp('transaction', next as unknown as Stored, expected),
        auditOp(call, { ...meta, entityType: 'transaction', entityId, action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
      ],
      effects: netEffects(existing, next),
    },
    next,
    ctx,
  );
}

/* ─────────────────────────── pending payments ─────────────────────────── */

async function pendingWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'pending:create') {
    const amountCents = requirePositiveCents(body.amountCents, 'Amount must be greater than zero.');
    if (!isIsoDate(String(body.addedAt))) throw gatewayError(400, 'validation_failed', 'A valid added date is required.');
    const timestamp = nowIso();
    const entity: PendingPayment = {
      id: newId('pend'),
      client: requireText(body.client, 'A client is required.'),
      amountCents,
      currency: currency(body.currency),
      status: 'open',
      addedAt: String(body.addedAt),
      note: clean(String(body.note ?? '')),
      daysWaiting: Math.max(0, daysBetween(String(body.addedAt), today())),
      priority: String(body.priority ?? 'normal'),
      dueDate: clean(String(body.dueDate ?? '')),
      account: clean(String(body.account ?? '')),
      clientId: clean(String(body.clientId ?? '')),
      project: clean(String(body.project ?? '')),
      syncVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      source: call.source as PendingPayment['source'],
      createdBy: call.actor,
      updatedBy: call.actor,
      legacy: false,
    };
    return commit(
      call,
      {
        writes: [
          createOp('pending', entity as unknown as Stored),
          auditOp(call, { ...meta, entityType: 'pending', entityId: entity.id, action: 'create', newSyncVersion: 1 }),
        ],
        effects: [],
      },
      entity,
      ctx,
    );
  }

  const entityId = String(body.id ?? '');
  const current = await getEntity<PendingPayment>('pending', entityId, ctx);
  assertAppRecord(current, 'Pending payment');
  const existing = current as PendingPayment;
  const expected = assertVersion(body.expectedSyncVersion, existing.syncVersion);

  if (call.action === 'pending:mark-paid') {
    if (existing.status === 'paid') {
      const linked = existing.linkedTransactionId ? await getEntity<Transaction>('transaction', existing.linkedTransactionId, ctx) : null;
      return { entity: { entity: existing, transaction: linked }, replayed: false };
    }
    if (existing.status !== 'open') throw gatewayError(400, 'validation_failed', 'Only an open pending payment can be settled.');
    const amountCents = body.amountCents === undefined ? existing.amountCents : requirePositiveCents(body.amountCents, 'Amount must be greater than zero.');
    const paidOn = body.paidOn === undefined ? today() : String(body.paidOn);
    if (!isIsoDate(paidOn)) throw gatewayError(400, 'validation_failed', 'A valid payment date is required.');

    const writes: WriteOp[] = [];
    const effects: TransactionEffect[] = [];
    let transaction: Transaction | null = null;
    if (body.createTransaction !== false) {
      const linked = linkedTransaction(call, {
        type: 'income',
        amountCents,
        currency: existing.currency,
        date: paidOn,
        description: `${existing.client} · payment received`,
        account: String(body.account ?? existing.account ?? 'Cash'),
        category: 'Freelance / Client',
        scope: 'business',
        note: clean(String(body.note ?? '')) ?? '',
        client: existing.client ?? '',
        project: existing.project ?? '',
      });
      transaction = linked.entity;
      writes.push(linked.op, auditOp(call, { ...meta, entityType: 'transaction', entityId: linked.entity.id, action: 'create', newSyncVersion: 1, summary: `linked to pending ${entityId}` }));
      effects.push(...linked.effects);
    }
    const next: PendingPayment = {
      ...existing,
      amountCents,
      status: 'paid',
      ...(transaction ? { linkedTransactionId: transaction.id } : {}),
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    writes.push(
      updateOp('pending', next as unknown as Stored, expected),
      auditOp(call, {
        ...meta,
        entityType: 'pending',
        entityId,
        action: 'mark_paid',
        previousSyncVersion: expected,
        newSyncVersion: next.syncVersion,
        summary: transaction ? 'linked income transaction created' : 'no transaction created',
      }),
    );
    return commit(call, { writes, effects }, { entity: next, transaction }, ctx);
  }

  if (call.action === 'pending:cancel') {
    if (existing.status === 'paid') throw gatewayError(400, 'validation_failed', 'A settled payment cannot be cancelled. Void the linked transaction instead.');
    if (existing.status === 'cancelled') return { entity: existing, replayed: false };
    const next: PendingPayment = {
      ...existing,
      status: 'cancelled',
      note: body.reason ? `${existing.note ? `${existing.note} · ` : ''}cancelled: ${String(body.reason)}` : existing.note,
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    return commit(
      call,
      {
        writes: [
          updateOp('pending', next as unknown as Stored, expected),
          auditOp(call, { ...meta, entityType: 'pending', entityId, action: 'cancel', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (existing.status !== 'open') throw gatewayError(400, 'validation_failed', 'Only an open pending payment can be edited.');
  const next: PendingPayment = {
    ...existing,
    ...(body.client !== undefined ? { client: requireText(body.client, 'A client is required.') } : {}),
    ...(body.amountCents !== undefined ? { amountCents: requirePositiveCents(body.amountCents, 'Amount must be greater than zero.') } : {}),
    ...(body.dueDate !== undefined ? { dueDate: clean(String(body.dueDate)) } : {}),
    ...(body.note !== undefined ? { note: clean(String(body.note)) } : {}),
    ...(body.priority !== undefined ? { priority: String(body.priority) } : {}),
    ...(body.account !== undefined ? { account: clean(String(body.account)) } : {}),
    ...(body.project !== undefined ? { project: clean(String(body.project)) } : {}),
    syncVersion: expected + 1,
    updatedAt: nowIso(),
    updatedBy: call.actor,
  };
  return commit(
    call,
    {
      writes: [
        updateOp('pending', next as unknown as Stored, expected),
        auditOp(call, { ...meta, entityType: 'pending', entityId, action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
      ],
      effects: [],
    },
    next,
    ctx,
  );
}

/* ─────────────────────────── debts ─────────────────────────── */

const debtPaidPercent = (originalCents: number, remainingCents: number): number =>
  originalCents > 0 ? Math.max(0, Math.min(100, ((originalCents - remainingCents) / originalCents) * 100)) : 0;

async function debtWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'debts:create') {
    const originalAmountCents = requirePositiveCents(body.originalAmountCents, 'The original amount must be greater than zero.');
    const timestamp = nowIso();
    const entity: Debt = {
      id: newId('debt'),
      creditor: requireText(body.creditor, 'A creditor is required.'),
      type: String(body.type ?? 'personal'),
      originalAmountCents,
      remainingAmountCents: originalAmountCents,
      interestRate: Number(body.interestRate) || 0,
      minimumPaymentCents: clampCents(body.minimumPaymentCents ?? 0),
      dueDate: clean(String(body.dueDate ?? '')),
      status: 'active',
      percentagePaid: 0,
      priority: String(body.priority ?? 'normal'),
      note: clean(String(body.note ?? '')),
      syncVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
      source: call.source as Debt['source'],
      createdBy: call.actor,
      updatedBy: call.actor,
      payments: [],
      legacy: false,
    };
    return commit(
      call,
      {
        writes: [
          createOp('debt', entity as unknown as Stored),
          auditOp(call, { ...meta, entityType: 'debt', entityId: entity.id, action: 'create', newSyncVersion: 1 }),
        ],
        effects: [],
      },
      entity,
      ctx,
    );
  }

  const entityId = String(body.id ?? '');
  const current = await getEntity<Debt>('debt', entityId, ctx);
  assertAppRecord(current, 'Debt');
  const existing = current as Debt;
  const expected = assertVersion(body.expectedSyncVersion, existing.syncVersion);

  if (call.action === 'debts:payment') {
    if (existing.status !== 'active') throw gatewayError(400, 'validation_failed', 'Only an active debt can receive a payment.');
    const amountCents = requirePositiveCents(body.amountCents, 'Amount must be greater than zero.');
    if (amountCents > existing.remainingAmountCents) throw gatewayError(400, 'validation_failed', 'The payment exceeds the remaining debt.');
    const paidOn = body.paidOn === undefined ? today() : String(body.paidOn);
    if (!isIsoDate(paidOn)) throw gatewayError(400, 'validation_failed', 'A valid payment date is required.');

    const writes: WriteOp[] = [];
    const effects: TransactionEffect[] = [];
    let transaction: Transaction | null = null;
    if (body.createTransaction === true) {
      const linked = linkedTransaction(call, {
        type: 'expense',
        amountCents,
        currency: 'EUR',
        date: paidOn,
        description: `${existing.creditor} · debt payment`,
        account: String(body.account ?? 'Cash'),
        category: String(body.category ?? 'Other'),
        scope: 'personal',
        note: clean(String(body.note ?? '')) ?? '',
      });
      transaction = linked.entity;
      writes.push(linked.op, auditOp(call, { ...meta, entityType: 'transaction', entityId: linked.entity.id, action: 'create', newSyncVersion: 1, summary: `linked to debt ${entityId}` }));
      effects.push(...linked.effects);
    }
    const payment: DebtPayment = {
      id: newId('debtpay'),
      amountCents,
      paidOn,
      note: clean(String(body.note ?? '')),
      ...(transaction ? { linkedTransactionId: transaction.id } : {}),
    };
    const remainingCents = existing.remainingAmountCents - amountCents;
    const next: Debt = {
      ...existing,
      remainingAmountCents: remainingCents,
      status: remainingCents <= 0 ? 'closed' : 'active',
      percentagePaid: debtPaidPercent(existing.originalAmountCents, remainingCents),
      // Payments are a running ledger, so keep them in payment-date order.
      payments: [...(existing.payments ?? []), payment].sort((a, b) => a.paidOn.localeCompare(b.paidOn)),
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    writes.push(
      updateOp('debt', next as unknown as Stored, expected),
      auditOp(call, {
        ...meta,
        entityType: 'debt',
        entityId,
        action: 'payment',
        previousSyncVersion: expected,
        newSyncVersion: next.syncVersion,
        summary: transaction ? 'linked expense transaction created' : 'payment recorded',
      }),
    );
    return commit(call, { writes, effects }, { entity: next, transaction }, ctx);
  }

  if (call.action === 'debts:close') {
    if (existing.remainingAmountCents > 0) throw gatewayError(400, 'validation_failed', 'Record the final payment before closing this debt.');
    if (existing.status === 'closed') return { entity: existing, replayed: false };
    const next: Debt = { ...existing, status: 'closed', syncVersion: expected + 1, updatedAt: nowIso(), updatedBy: call.actor };
    return commit(
      call,
      {
        writes: [
          updateOp('debt', next as unknown as Stored, expected),
          auditOp(call, { ...meta, entityType: 'debt', entityId, action: 'close', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (existing.status !== 'active') throw gatewayError(400, 'validation_failed', 'Only an active debt can be edited.');
  const next: Debt = {
    ...existing,
    ...(body.creditor !== undefined ? { creditor: requireText(body.creditor, 'A creditor is required.') } : {}),
    ...(body.type !== undefined ? { type: String(body.type) } : {}),
    ...(body.interestRate !== undefined ? { interestRate: Number(body.interestRate) || 0 } : {}),
    ...(body.minimumPaymentCents !== undefined ? { minimumPaymentCents: clampCents(body.minimumPaymentCents) } : {}),
    ...(body.dueDate !== undefined ? { dueDate: clean(String(body.dueDate)) } : {}),
    ...(body.priority !== undefined ? { priority: String(body.priority) } : {}),
    ...(body.note !== undefined ? { note: clean(String(body.note)) } : {}),
    syncVersion: expected + 1,
    updatedAt: nowIso(),
    updatedBy: call.actor,
  };
  return commit(
    call,
    {
      writes: [
        updateOp('debt', next as unknown as Stored, expected),
        auditOp(call, { ...meta, entityType: 'debt', entityId, action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
      ],
      effects: [],
    },
    next,
    ctx,
  );
}

/* ─────────────────────────── invoices ─────────────────────────── */

const MAX_INVOICE_ITEMS = 100;

function buildInvoiceItems(rawItems: unknown): InvoiceLineItem[] {
  const items = Array.isArray(rawItems) ? rawItems : [];
  if (!items.length) throw gatewayError(400, 'validation_failed', 'An invoice needs at least one line item.');
  if (items.length > MAX_INVOICE_ITEMS) throw gatewayError(400, 'validation_failed', 'An invoice can have at most 100 line items.');
  return items.map((raw, index) => {
    const input = (raw ?? {}) as Stored;
    const description = requireText(input.description, 'Every line item needs a description.');
    const quantityMilli = Math.round(Number(input.quantityMilli) || 0);
    if (!(quantityMilli > 0)) throw gatewayError(400, 'validation_failed', 'Line item quantity must be greater than zero.');
    const unitPriceCents = clampCents(input.unitPriceCents);
    if (!(unitPriceCents > 0)) throw gatewayError(400, 'validation_failed', 'Line item price must be greater than zero.');
    const item = buildLineItem(
      {
        id: text(input.id) ?? undefined,
        description,
        quantityMilli,
        unitPriceCents,
        taxRateBasisPoints: clampInt(input.taxRateBasisPoints, 0, 10_000, 0),
      } as Parameters<typeof buildLineItem>[0],
      index,
    );
    // Line item ids are part of the stored document, so they must stay stable
    // across an edit that does not touch them.
    return { ...item, id: text(input.id) ?? `li_${randomUUID().replace(/-/g, '').slice(0, 12)}` };
  });
}

async function reserveInvoiceNumber(ctx: Ctx): Promise<{ prefix: string; sequence: number }> {
  const result = await request<{ prefix: string; sequence: number }[]>(
    ctx.config,
    '/rest/v1/rpc/finance_reserve_invoice_number',
    { method: 'POST', body: '{}' },
    ctx.fetch,
    WRITE_TIMEOUT_MS,
  );
  const value = Array.isArray(result.data) ? result.data[0] : undefined;
  if (!value) throw gatewayError(502, 'invalid_response', 'Could not reserve an invoice number.');
  return value;
}

/**
 * A one-off client still needs a stable id for linkage and analytics. An unknown
 * `clientId` in the request is never trusted to name a client that does not
 * exist, so a new one is created instead — the invoice then points at a real row.
 */
async function ensureClient(body: Stored, ctx: Ctx): Promise<Client> {
  const requestedId = text(body.clientId);
  if (requestedId) {
    const existing = await getEntity<Client>('client', requestedId, ctx);
    if (existing) return existing;
  }
  const timestamp = nowIso();
  const client: Client = {
    id: newId('client'),
    name: requireText(body.clientName, 'A client name is required.'),
    company: clean(String(body.clientCompany ?? '')),
    email: clean(String(body.clientEmail ?? '')),
    address: clean(String(body.clientAddress ?? '')),
    defaultCurrency: currency(body.currency),
    createdAt: timestamp,
    updatedAt: timestamp,
    syncVersion: 1,
    legacy: false,
  };
  return client;
}

const assertInvoiceStatusEditable = (current: Invoice, next: string): void => {
  if (!['draft', 'sent', 'viewed'].includes(next)) {
    throw gatewayError(400, 'validation_failed', 'An invoice status is decided by its payments, not set by hand.');
  }
  if (current.amountPaidCents > 0) {
    throw gatewayError(400, 'validation_failed', 'An invoice with recorded payments cannot change status by hand.');
  }
  if (current.status !== 'draft') throw gatewayError(400, 'validation_failed', 'Only a draft invoice can be sent from here.');
  if (next === 'draft') throw gatewayError(400, 'validation_failed', 'The invoice is already a draft.');
};

async function invoiceWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'invoices:create') {
    const prefs = await settings(ctx);
    const clientName = requireText(body.clientName, 'A client name is required.');
    const items = buildInvoiceItems(body.lineItems);
    const totals = calculateInvoiceTotals(items, clampCents(body.discountCents ?? 0));
    const issueDate = body.issueDate === undefined ? today() : String(body.issueDate);
    if (!isIsoDate(issueDate)) throw gatewayError(400, 'validation_failed', 'A valid issue date is required.');
    const dueDate = body.dueDate === undefined ? addDays(issueDate, prefs.defaultInvoiceDueDays) : String(body.dueDate);
    if (!isIsoDate(dueDate)) throw gatewayError(400, 'validation_failed', 'A valid due date is required.');

    // Reserve the number only once the request is known to be valid, so a
    // rejected create never burns an invoice number.
    const reservation = await reserveInvoiceNumber(ctx);
    const client = await ensureClient({ ...body, clientName }, ctx);
    const timestamp = nowIso();
    const entity: Invoice = {
      id: newId('inv'),
      invoiceNumber: formatInvoiceNumber(reservation.prefix, reservation.sequence),
      status: body.status === 'sent' ? 'sent' : 'draft',
      clientId: client.id,
      clientName,
      clientEmail: clean(String(body.clientEmail ?? client.email ?? '')),
      clientCompany: clean(String(body.clientCompany ?? client.company ?? '')),
      clientAddress: clean(String(body.clientAddress ?? client.address ?? '')),
      currency: currency(body.currency),
      issueDate,
      dueDate,
      lineItems: items,
      ...totals,
      amountPaidCents: 0,
      remainingCents: totals.totalCents,
      notes: clean(String(body.notes ?? '')),
      paymentInstructions: clean(String(body.paymentInstructions ?? prefs.businessName ?? '')),
      createdAt: timestamp,
      updatedAt: timestamp,
      source: call.source as Invoice['source'],
      syncVersion: 1,
      createdBy: call.actor,
      updatedBy: call.actor,
      payments: [],
      legacy: false,
    };
    const writes: WriteOp[] = [];
    // An implicit client is created in the same transaction as the invoice, so a
    // rejected invoice can never leave an orphan client behind.
    if (!text(body.clientId)) writes.push(createOp('client', client as unknown as Stored));
    writes.push(createOp('invoice', entity as unknown as Stored));
    writes.push(auditOp(call, { ...meta, entityType: 'invoice', entityId: entity.id, action: 'create', newSyncVersion: 1, summary: `${items.length} line items` }));
    return commit(call, { writes, effects: [] }, entity, ctx);
  }

  const entityId = String(body.id ?? '');
  const current = await getEntity<Invoice>('invoice', entityId, ctx);
  assertAppRecord(current, 'Invoice');
  const existing = current as Invoice;
  const expected = assertVersion(body.expectedSyncVersion, existing.syncVersion);

  if (call.action === 'invoices:payment') {
    if (existing.status === 'cancelled') throw gatewayError(400, 'validation_failed', 'A cancelled invoice cannot receive payments.');
    if (existing.status === 'draft') throw gatewayError(400, 'validation_failed', 'Send the invoice before recording a payment.');
    const amountCents = requirePositiveCents(body.amountCents, 'Amount must be greater than zero.');
    const totalAfter = existing.amountPaidCents + amountCents;
    if (totalAfter > existing.totalCents) throw gatewayError(400, 'validation_failed', 'The payment exceeds the invoice total.');
    const paidOn = body.paidOn === undefined ? today() : String(body.paidOn);
    if (!isIsoDate(paidOn)) throw gatewayError(400, 'validation_failed', 'A valid payment date is required.');

    // Exactly ONE linked income transaction, and only on final settlement: a
    // partial payment must never book revenue twice.
    const willSettle = totalAfter >= existing.totalCents;
    const writes: WriteOp[] = [];
    const effects: TransactionEffect[] = [];
    let transaction: Transaction | null = null;
    if (body.createTransaction !== false && willSettle && !existing.linkedTransactionId) {
      const linked = linkedTransaction(call, {
        type: 'income',
        amountCents: totalAfter,
        currency: existing.currency,
        date: paidOn,
        description: `${existing.invoiceNumber} · ${existing.clientName}`,
        account: String(body.account ?? 'Cash'),
        category: 'Freelance / Client',
        scope: 'business',
        note: clean(String(body.note ?? '')) ?? '',
        client: existing.clientName,
      });
      transaction = linked.entity;
      writes.push(linked.op, auditOp(call, { ...meta, entityType: 'transaction', entityId: linked.entity.id, action: 'create', newSyncVersion: 1, summary: `linked to invoice ${entityId}` }));
      effects.push(...linked.effects);
    }
    const payment: InvoicePayment = {
      id: newId('invpay'),
      amountCents,
      paidOn,
      method: clean(String(body.method ?? '')),
      note: clean(String(body.note ?? '')),
      ...(transaction ? { linkedTransactionId: transaction.id } : {}),
    };
    const remainingCents = existing.totalCents - totalAfter;
    const next: Invoice = {
      ...existing,
      amountPaidCents: totalAfter,
      remainingCents,
      status: deriveInvoiceStatus(existing.status, remainingCents, existing.totalCents, existing.dueDate, today()),
      ...(transaction ? { linkedTransactionId: transaction.id } : {}),
      payments: [...(existing.payments ?? []), payment].sort((a, b) => a.paidOn.localeCompare(b.paidOn)),
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    writes.push(
      updateOp('invoice', next as unknown as Stored, expected),
      auditOp(call, {
        ...meta,
        entityType: 'invoice',
        entityId,
        action: 'payment',
        previousSyncVersion: expected,
        newSyncVersion: next.syncVersion,
        summary: transaction ? 'invoice settled, income transaction created' : 'partial payment recorded',
      }),
    );
    return commit(call, { writes, effects }, { entity: next, transaction }, ctx);
  }

  if (call.action === 'invoices:cancel') {
    if (existing.status === 'cancelled') return { entity: existing, replayed: false };
    if (existing.amountPaidCents > 0) throw gatewayError(400, 'validation_failed', 'An invoice with recorded payments cannot be cancelled.');
    const next: Invoice = {
      ...existing,
      status: 'cancelled' as InvoiceStatus,
      notes: body.reason ? `${existing.notes ? `${existing.notes} · ` : ''}cancelled: ${String(body.reason)}` : existing.notes,
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    return commit(
      call,
      {
        writes: [
          updateOp('invoice', next as unknown as Stored, expected),
          auditOp(call, { ...meta, entityType: 'invoice', entityId, action: 'cancel', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (call.action === 'invoices:duplicate') {
    const prefs = await settings(ctx);
    const issueDate = body.issueDate === undefined ? today() : String(body.issueDate);
    if (!isIsoDate(issueDate)) throw gatewayError(400, 'validation_failed', 'A valid issue date is required.');
    const dueDate = body.dueDate === undefined ? addDays(issueDate, prefs.defaultInvoiceDueDays) : String(body.dueDate);
    if (!isIsoDate(dueDate)) throw gatewayError(400, 'validation_failed', 'A valid due date is required.');
    const reservation = await reserveInvoiceNumber(ctx);
    const timestamp = nowIso();
    const clientId = text(body.clientId) ?? existing.clientId;
    const next: Invoice = {
      ...existing,
      id: newId('inv'),
      invoiceNumber: formatInvoiceNumber(reservation.prefix, reservation.sequence),
      status: 'draft',
      clientId,
      clientName: text(body.clientName) ?? existing.clientName,
      issueDate,
      dueDate,
      lineItems: existing.lineItems.map((item) => ({ ...item, id: `li_${randomUUID().replace(/-/g, '').slice(0, 12)}` })),
      amountPaidCents: 0,
      remainingCents: existing.totalCents,
      createdAt: timestamp,
      updatedAt: timestamp,
      paidAt: undefined,
      linkedTransactionId: undefined,
      payments: [],
      source: call.source as Invoice['source'],
      syncVersion: 1,
      createdBy: call.actor,
      updatedBy: call.actor,
      legacy: false,
    };
    return commit(
      call,
      {
        writes: [
          createOp('invoice', next as unknown as Stored),
          auditOp(call, { ...meta, entityType: 'invoice', entityId: next.id, action: 'duplicate', newSyncVersion: 1, summary: `duplicated from ${entityId}` }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (existing.status === 'paid' || existing.status === 'cancelled') {
    throw gatewayError(400, 'validation_failed', `A ${existing.status} invoice cannot be edited.`);
  }
  // The status is derived from the money, never taken from the request: only a
  // draft → sent move is a legitimate edit.
  if (body.status !== undefined) assertInvoiceStatusEditable(existing, String(body.status));

  const next: Invoice = {
    ...existing,
    ...(body.clientEmail !== undefined ? { clientEmail: clean(String(body.clientEmail)) } : {}),
    ...(body.clientCompany !== undefined ? { clientCompany: clean(String(body.clientCompany)) } : {}),
    ...(body.clientAddress !== undefined ? { clientAddress: clean(String(body.clientAddress)) } : {}),
    ...(body.issueDate !== undefined ? { issueDate: String(body.issueDate) } : {}),
    ...(body.dueDate !== undefined ? { dueDate: String(body.dueDate) } : {}),
    ...(body.notes !== undefined ? { notes: clean(String(body.notes)) } : {}),
    ...(body.paymentInstructions !== undefined ? { paymentInstructions: clean(String(body.paymentInstructions)) } : {}),
    ...(body.status !== undefined ? { status: body.status as InvoiceStatus } : {}),
    syncVersion: expected + 1,
    updatedAt: nowIso(),
    updatedBy: call.actor,
  };
  if (body.lineItems !== undefined || body.discountCents !== undefined) {
    const items = body.lineItems !== undefined ? buildInvoiceItems(body.lineItems) : existing.lineItems;
    const totals = calculateInvoiceTotals(items, body.discountCents === undefined ? existing.discountCents : clampCents(body.discountCents));
    if (totals.totalCents < existing.amountPaidCents) throw gatewayError(400, 'validation_failed', 'The new total is below the amount already paid.');
    next.lineItems = items;
    next.subtotalCents = totals.subtotalCents;
    next.taxCents = totals.taxCents;
    next.discountCents = totals.discountCents;
    next.totalCents = totals.totalCents;
    next.remainingCents = totals.totalCents - existing.amountPaidCents;
  }
  return commit(
    call,
    {
      writes: [
        updateOp('invoice', next as unknown as Stored, expected),
        auditOp(call, { ...meta, entityType: 'invoice', entityId, action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
      ],
      effects: [],
    },
    next,
    ctx,
  );
}

/* ─────────────────────────── clients ─────────────────────────── */

async function clientWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'clients:create') {
    const timestamp = nowIso();
    const entity: Client = {
      id: newId('client'),
      name: requireText(body.name, 'A client name is required.'),
      company: clean(String(body.company ?? '')),
      email: clean(String(body.email ?? '')),
      phone: clean(String(body.phone ?? '')),
      country: clean(String(body.country ?? '')),
      address: clean(String(body.address ?? '')),
      notes: clean(String(body.notes ?? '')),
      defaultCurrency: currency(body.defaultCurrency),
      createdAt: timestamp,
      updatedAt: timestamp,
      syncVersion: 1,
      legacy: false,
    };
    return commit(
      call,
      {
        writes: [
          createOp('client', entity as unknown as Stored),
          auditOp(call, { ...meta, entityType: 'client', entityId: entity.id, action: 'create', newSyncVersion: 1 }),
        ],
        effects: [],
      },
      entity,
      ctx,
    );
  }

  const entityId = String(body.id ?? '');
  const current = await getEntity<Client>('client', entityId, ctx);
  assertAppRecord(current, 'Client');
  const existing = current as Client;
  const expected = assertVersion(body.expectedSyncVersion, existing.syncVersion);
  const next: Client = {
    ...existing,
    ...(body.name !== undefined ? { name: requireText(body.name, 'A client name is required.') } : {}),
    ...(body.company !== undefined ? { company: clean(String(body.company)) } : {}),
    ...(body.email !== undefined ? { email: clean(String(body.email)) } : {}),
    ...(body.phone !== undefined ? { phone: clean(String(body.phone)) } : {}),
    ...(body.country !== undefined ? { country: clean(String(body.country)) } : {}),
    ...(body.address !== undefined ? { address: clean(String(body.address)) } : {}),
    ...(body.notes !== undefined ? { notes: clean(String(body.notes)) } : {}),
    ...(body.defaultCurrency !== undefined ? { defaultCurrency: currency(body.defaultCurrency) } : {}),
    syncVersion: expected + 1,
    updatedAt: nowIso(),
  };
  return commit(
    call,
    {
      writes: [
        updateOp('client', next as unknown as Stored, expected),
        auditOp(call, { ...meta, entityType: 'client', entityId, action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
      ],
      effects: [],
    },
    next,
    ctx,
  );
}

/* ─────────────────────────── recurring rules ─────────────────────────── */

async function recurringWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'recurring:create') {
    const name = requireText(body.name, 'A name is required.');
    const account = requireText(body.account, 'An account is required.');
    const amountCents = requirePositiveCents(body.amountCents, 'Amount must be greater than zero.');
    if (!FREQUENCIES.includes(String(body.frequency))) throw gatewayError(400, 'validation_failed', 'Unsupported frequency.');
    if (!isIsoDate(String(body.nextDueDate))) throw gatewayError(400, 'validation_failed', 'A valid next due date is required.');
    const timestamp = nowIso();
    const entity: RecurringRule = {
      id: newId('rec'),
      name,
      amountCents,
      currency: currency(body.currency),
      frequency: body.frequency as RecurringRule['frequency'],
      category: String(body.category ?? 'Other'),
      account,
      scope: (body.scope ?? 'personal') as RecurringRule['scope'],
      nextDueDate: String(body.nextDueDate),
      active: body.active !== false,
      autoCreate: body.autoCreate === true,
      note: clean(String(body.note ?? '')),
      syncVersion: 1,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    return commit(
      call,
      {
        writes: [
          createOp('recurring', entity as unknown as Stored),
          auditOp(call, { ...meta, entityType: 'recurring', entityId: entity.id, action: 'create', newSyncVersion: 1 }),
        ],
        effects: [],
      },
      entity,
      ctx,
    );
  }

  const entityId = String(body.id ?? '');
  const current = await getEntity<RecurringRule>('recurring', entityId, ctx);
  if (!current) throw gatewayError(404, 'not_found', 'Recurring rule not found.');
  const existing = current as RecurringRule;
  const expected = assertVersion(body.expectedSyncVersion, existing.syncVersion);
  if (body.frequency !== undefined && !FREQUENCIES.includes(String(body.frequency))) {
    throw gatewayError(400, 'validation_failed', 'Unsupported frequency.');
  }
  if (body.nextDueDate !== undefined && !isIsoDate(String(body.nextDueDate))) {
    throw gatewayError(400, 'validation_failed', 'A valid next due date is required.');
  }
  const next: RecurringRule = {
    ...existing,
    ...(body.name !== undefined ? { name: requireText(body.name, 'A name is required.') } : {}),
    ...(body.amountCents !== undefined ? { amountCents: requirePositiveCents(body.amountCents, 'Amount must be greater than zero.') } : {}),
    ...(body.frequency !== undefined ? { frequency: body.frequency as RecurringRule['frequency'] } : {}),
    ...(body.category !== undefined ? { category: String(body.category) } : {}),
    ...(body.account !== undefined ? { account: requireText(body.account, 'An account is required.') } : {}),
    ...(body.scope !== undefined ? { scope: body.scope as RecurringRule['scope'] } : {}),
    ...(body.nextDueDate !== undefined ? { nextDueDate: String(body.nextDueDate) } : {}),
    ...(body.active !== undefined ? { active: body.active === true } : {}),
    ...(body.autoCreate !== undefined ? { autoCreate: body.autoCreate === true } : {}),
    ...(body.note !== undefined ? { note: clean(String(body.note)) } : {}),
    syncVersion: expected + 1,
    updatedAt: nowIso(),
  };
  return commit(
    call,
    {
      writes: [
        updateOp('recurring', next as unknown as Stored, expected),
        auditOp(call, { ...meta, entityType: 'recurring', entityId, action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
      ],
      effects: [],
    },
    next,
    ctx,
  );
}

/* ─────────────────────────── singleton documents ─────────────────────────── */

async function singletonWrite(call: WriteCall, ctx: Ctx): Promise<{ entity: unknown; replayed: boolean }> {
  const body = call.body;
  const meta = auditMeta(call);

  if (call.action === 'workbook:setup') {
    // Postgres has no workbook to create: the schema is applied by migration and
    // the tables are reported as the existing structure. Answering honestly (and
    // changing nothing) keeps the route working for the web setup screen.
    return { entity: { created: [], existing: SUPABASE_TABLES }, replayed: false };
  }

  if (call.action === 'budget:update') {
    const stored = await getEntity<Budget>('budget', 'singleton', ctx);
    const current: Budget = stored ?? { month: today().slice(0, 7), protectedReserveCents: 0, categories: [], syncVersion: 1 };
    const expected = assertVersion(body.expectedSyncVersion, current.syncVersion);
    const limits = (body.categoryLimits ?? undefined) as Record<string, unknown> | undefined;
    const known = (current.categories ?? []).map((category) => category.name);
    const categories = (current.categories ?? []).map((category) => ({ ...category }));
    if (limits) {
      for (const [name, value] of Object.entries(limits)) {
        const match = known.find((candidate) => fold(candidate) === fold(name));
        // A limit may only be set on a category that already exists: silently
        // inventing one would fabricate a budget line the user never set.
        if (!match) throw gatewayError(400, 'validation_failed', `Budget category not found: ${name}`);
        const target = categories.find((category) => category.name === match);
        if (target) target.limitCents = clampCents(value);
      }
    }
    const next: Budget = {
      ...current,
      protectedReserveCents: body.protectedReserveCents === undefined ? current.protectedReserveCents : clampCents(body.protectedReserveCents),
      categories,
      syncVersion: expected + 1,
      updatedAt: nowIso(),
      updatedBy: call.actor,
    };
    return commit(
      call,
      {
        writes: [
          singletonOp('budget', next as unknown as Stored, stored, expected),
          auditOp(call, {
            ...meta,
            entityType: 'budget',
            entityId: today().slice(0, 7),
            action: 'update',
            previousSyncVersion: expected,
            newSyncVersion: next.syncVersion,
            summary: limits ? `${Object.keys(limits).length} limits` : 'reserve',
          }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (call.action === 'car-goal:update') {
    const stored = await getEntity<CarGoalDocument>('car-goal', 'singleton', ctx);
    const current: CarGoalDocument = stored ?? { currentCents: 0, targetCents: 0, minimumMonthlyCents: 0, syncVersion: 1 };
    const expected = assertVersion(body.expectedSyncVersion, current.syncVersion);
    const next: CarGoalDocument = {
      ...current,
      ...(body.targetCents !== undefined ? { targetCents: clampCents(body.targetCents) } : {}),
      ...(body.minimumMonthlyCents !== undefined ? { minimumMonthlyCents: clampCents(body.minimumMonthlyCents) } : {}),
      syncVersion: expected + 1,
      updatedAt: nowIso(),
    };
    return commit(
      call,
      {
        writes: [
          singletonOp('car-goal', next as unknown as Stored, stored, expected),
          auditOp(call, { ...meta, entityType: 'carGoal', entityId: 'car-goal', action: 'update', previousSyncVersion: expected, newSyncVersion: next.syncVersion }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  if (call.action === 'settings:update') {
    const stored = await getEntity<AppSettings>('settings', 'singleton', ctx);
    const current = normalizeSettings(stored);
    const expected = assertVersion(body.expectedSyncVersion, current.syncVersion);
    // Only documented settings keys are writable: an arbitrary body key must
    // never be merged into the stored document.
    const patch: Stored = {};
    for (const [key, value] of Object.entries(body)) {
      if ((SETTING_KEYS as readonly string[]).includes(key)) patch[key] = value;
    }
    if (!Object.keys(patch).length) throw gatewayError(400, 'validation_failed', 'No settings were provided.');
    const next = normalizeSettings({ ...current, ...patch, syncVersion: expected + 1, updatedAt: nowIso() });
    return commit(
      call,
      {
        writes: [
          singletonOp('settings', next as unknown as Stored, stored, expected),
          auditOp(call, { ...meta, entityType: 'settings', entityId: 'settings', action: 'update', newSyncVersion: next.syncVersion, summary: `${Object.keys(patch).length} keys` }),
        ],
        effects: [],
      },
      next,
      ctx,
    );
  }

  throw gatewayError(400, 'invalid_action', 'Unsupported Supabase mutation.');
}

/* ─────────────────────────── transaction list ─────────────────────────── */

/** A SQL LIKE pattern for PostgREST: `*` is the wildcard, `%`/`_` are escaped. */
const ilikePattern = (needle: string): string => `*${needle.replace(/[\\%_]/g, (character) => `\\${character}`)}*`;

function transactionFacets(ctx: Ctx): Promise<{ accounts: string[]; categories: string[]; types: string[]; months: string[] }> {
  return ctx.snapshot.read('transaction:facets', async () => {
    const result = await request<{ accounts?: string[]; categories?: string[]; types?: string[]; months?: string[] }>(
      ctx.config,
      '/rest/v1/rpc/finance_transaction_facets',
      { method: 'POST', body: '{}' },
      ctx.fetch,
    );
    const facets = result.data ?? {};
    return {
      accounts: facets.accounts ?? [],
      categories: facets.categories ?? [],
      types: (facets.types ?? []) as TransactionType[],
      // Newest month first, like the Sheets read.
      months: (facets.months ?? []).slice().reverse(),
    };
  });
}

async function transactionsRead(params: Record<string, string>, ctx: Ctx): Promise<unknown> {
  const page = clampInt(params.page, 1, 100_000, 1);
  const pageSize = clampInt(params.pageSize, 1, 200, 50);
  const filters: Record<string, string> = {};
  if (params.id) filters.id = `eq.${params.id}`;
  if (params.month) filters.month = `eq.${params.month}`;
  if (params.account) filters.account = `eq.${params.account}`;
  if (params.category) filters.category = `eq.${params.category}`;
  if (params.type) filters.type = `eq.${params.type}`;
  if (params.scope) filters.scope = `eq.${params.scope}`;
  if (params.startDate && params.endDate) filters.and = `(date.gte.${params.startDate},date.lte.${params.endDate})`;
  else if (params.startDate) filters.date = `gte.${params.startDate}`;
  else if (params.endDate) filters.date = `lte.${params.endDate}`;
  const search = params.search?.trim().toLowerCase();
  if (search) filters.search_text = `ilike.${ilikePattern(search)}`;

  const [page1, facets] = await Promise.all([
    listRows('transaction', ctx, {
      order: 'date.desc,id.desc',
      limit: pageSize,
      offset: (page - 1) * pageSize,
      filters,
      count: true,
    }),
    transactionFacets(ctx),
  ]);

  return {
    items: page1.rows.map((row) => row.data as unknown as Transaction),
    total: page1.total ?? page1.rows.length,
    page,
    pageSize,
    facets,
  };
}

/* ─────────────────────────── dashboard / analytics ─────────────────────────── */

const FREELANCE_PATTERN = /freelance|client|contract/i;

function analyticsSummary(transactions: Transaction[], asOf: string): { incomeYtdCents: number; freelanceContractingYtdCents: number; averageSixMonthIncomeCents: number; businessIncomeMonthEurCents: number; monthLabel: string } {
  const month = asOf.slice(0, 7);
  const year = asOf.slice(0, 4);
  const ytd = calculateYearToDate(transactions, year, 'EUR');
  const businessEurIncome = (candidate: Transaction): boolean =>
    candidate.currency === 'EUR' && candidate.scope === 'business' && candidate.type === 'income' && candidate.status !== 'void';
  return {
    incomeYtdCents: ytd.incomeCents,
    freelanceContractingYtdCents: transactions
      .filter((candidate) => candidate.currency === 'EUR' && candidate.type === 'income' && candidate.status !== 'void' && candidate.date.startsWith(year))
      .filter((candidate) => candidate.scope === 'business' || FREELANCE_PATTERN.test(`${candidate.category} ${candidate.description}`))
      .reduce((sum, candidate) => sum + toCents(candidate.amount), 0),
    averageSixMonthIncomeCents: calculateAverageMonthlyIncome(transactions, month, 6, 'EUR'),
    businessIncomeMonthEurCents: transactions
      .filter((candidate) => businessEurIncome(candidate) && monthOf(candidate.date) === month)
      .reduce((sum, candidate) => sum + toCents(candidate.amount), 0),
    monthLabel: month,
  };
}

async function dashboardRead(ctx: Ctx): Promise<unknown> {
  const asOf = today();
  const month = asOf.slice(0, 7);
  const previous = previousMonth(month);
  const [accountRows, pending, debtRows, budgetDoc, goal, ledger] = await Promise.all([
    accounts(ctx),
    pendingPayments(ctx),
    debts(ctx),
    budgetDocument(ctx),
    carGoal(ctx),
    transactionWindow(month, ctx),
  ]);

  const totalBalance = calculateTotalBalance(accountRows);
  return {
    asOf,
    month,
    totalBalance,
    monthlyIncome: { EUR: calculateMonthlyIncome(ledger, month, 'EUR'), USD: calculateMonthlyIncome(ledger, month, 'USD') },
    monthlySpending: { EUR: calculateMonthlySpending(ledger, month, 'EUR'), USD: calculateMonthlySpending(ledger, month, 'USD') },
    previousMonthSpending: { EUR: calculateMonthlySpending(ledger, previous, 'EUR'), USD: calculateMonthlySpending(ledger, previous, 'USD') },
    netCashflow: calculateNetCashflow(ledger, month),
    availableMoneyCents: calculateAvailableMoney(totalBalance, budgetDoc.protectedReserveCents),
    pendingByCurrency: calculatePendingByCurrency(pending),
    pendingClientCount: pending.filter((row) => isOpenStatus(row.status)).length,
    debtTotalCents: calculateDebtTotal(debtRows),
    debtActiveCount: debtRows.filter((row) => isOpenStatus(row.status)).length,
    carFund: { currentCents: clampCents(goal.currentCents), targetCents: clampCents(goal.targetCents), minimumMonthlyCents: clampCents(goal.minimumMonthlyCents) },
    recentTransactions: ledger
      .slice()
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
      .slice(0, 8),
    analytics: analyticsSummary(ledger, asOf),
  };
}

/* ─────────────────────────── invoices list ─────────────────────────── */

async function invoicesRead(params: Record<string, string>, ctx: Ctx): Promise<unknown> {
  const page = clampInt(params.page, 1, 100_000, 1);
  const pageSize = clampInt(params.pageSize, 1, 200, 50);
  const filters: Record<string, string> = {};
  if (params.id) filters.id = `eq.${params.id}`;
  if (params.status) filters.status = `eq.${params.status}`;
  // `clientId` lives inside the invoice document; PostgREST can filter a jsonb key directly.
  if (params.clientId) filters['data->>clientId'] = `eq.${params.clientId}`;
  const search = params.search?.trim().toLowerCase();
  if (search) filters.search_text = `ilike.${ilikePattern(search)}`;

  const result = await listRows('invoice', ctx, {
    order: 'date.desc,ref.desc',
    limit: pageSize,
    offset: (page - 1) * pageSize,
    filters,
    count: true,
  });
  const items = result.rows.map((row) => row.data as unknown as Invoice);
  return {
    items,
    total: result.total ?? items.length,
    page,
    pageSize,
    // Totals describe the page that was returned, which is what the invoice
    // screen renders. Cancelled invoices are excluded from billed/outstanding.
    totals: items.reduce(
      (totals, invoice) => ({
        billedCents: totals.billedCents + (invoice.status === 'cancelled' ? 0 : invoice.totalCents),
        paidCents: totals.paidCents + invoice.amountPaidCents,
        outstandingCents: totals.outstandingCents + (invoice.status === 'cancelled' ? 0 : invoice.remainingCents),
      }),
      { billedCents: 0, paidCents: 0, outstandingCents: 0 },
    ),
  };
}

/* ─────────────────────────── audit list ─────────────────────────── */

async function auditRead(params: Record<string, string>, ctx: Ctx): Promise<unknown> {
  const limit = clampInt(params.limit, 1, 200, 50);
  const filters: Record<string, string> = {};
  // Filters are applied BEFORE the limit so a record's history can be requested
  // on its own, exactly like the Sheets read.
  if (params.entityId) filters.entity_id = `eq.${params.entityId}`;
  if (params.entityType) filters.entity_type = `eq.${params.entityType}`;
  const result = await listRows('audit', ctx, { order: 'sort_at.desc,created_at.desc', limit, filters, count: true });
  const items = result.rows.map((row) => row.data as unknown as AuditEntry);
  return { items, total: result.total ?? items.length };
}

/* ─────────────────────────── public reads ─────────────────────────── */

export async function callSupabaseRead(
  segment: string,
  params: Record<string, string>,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
  snapshot: ReadSnapshot = new ReadSnapshot(),
): Promise<unknown> {
  const ctx: Ctx = { config, fetch: fetchImpl, snapshot };
  switch (segment) {
    case 'transactions':
      return transactionsRead(params, ctx);
    case 'dashboard':
      return dashboardRead(ctx);
    case 'accounts':
      return { items: await accounts(ctx) };
    case 'pending':
      return {
        items: (await pendingPayments(ctx)).map((row) => ({ ...row, daysWaiting: Math.max(0, daysBetween(row.addedAt, today())) })),
      };
    case 'debts':
      return {
        items: (await debts(ctx)).map((row) => ({
          ...row,
          remainingAmountCents: clampCents(row.remainingAmountCents),
          originalAmountCents: clampCents(row.originalAmountCents),
          minimumPaymentCents: clampCents(row.minimumPaymentCents),
          percentagePaid: debtPaidPercent(row.originalAmountCents, row.remainingAmountCents),
        })),
      };
    case 'budget':
      return budgetRead(ctx);
    case 'car-goal': {
      const goal = await carGoal(ctx);
      return { currentCents: clampCents(goal.currentCents), targetCents: clampCents(goal.targetCents), minimumMonthlyCents: clampCents(goal.minimumMonthlyCents) };
    }
    case 'analytics': {
      const asOf = today();
      const ledger = await transactionWindow(asOf.slice(0, 7), ctx);
      return analyticsSummary(ledger, asOf);
    }
    case 'clients':
      return { items: await clients(ctx) };
    case 'invoices':
      return invoicesRead(params, ctx);
    case 'recurring':
      return { items: await recurringRules(ctx) };
    case 'settings':
      return settings(ctx);
    case 'audit':
      return auditRead(params, ctx);
    default:
      throw gatewayError(400, 'invalid_action', `Supabase does not implement read segment ${segment}.`);
  }
}

/**
 * SQL returns a JSON null for an absent field, but the public search contract
 * models "absent" as a missing key. Dropping nulls here keeps the stored
 * representation and the wire contract identical.
 */
function omitNulls<T>(value: T): T {
  if (Array.isArray(value)) return value.map(omitNulls) as unknown as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== null)
        .map(([key, item]) => [key, omitNulls(item)]),
    ) as T;
  }
  return value;
}

/**
 * Substring search across transactions, invoices, pending payments, debts and
 * clients, filtered by the indexed `search_text` column instead of pulling
 * collections into Node. The response shape is the existing search contract.
 */
export async function searchSupabase(
  query: string,
  limit: number,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ query: string; total: number; truncated: boolean; groups: { kind: string; items: Stored[] }[] }> {
  const needle = String(query ?? '').trim().toLowerCase();
  const take = Math.min(50, Math.max(1, Math.trunc(Number(limit) || 20)));
  if (!needle) return { query: '', total: 0, truncated: false, groups: [] };
  const result = await request<{ groups?: { kind: string; items: Stored[] }[] }>(
    config,
    '/rest/v1/rpc/finance_search',
    { method: 'POST', body: JSON.stringify({ p_query: needle, p_limit: take }) },
    fetchImpl,
  );
  const groups = omitNulls(result.data?.groups ?? []);
  const total = groups.reduce((sum, group) => sum + (group.items?.length ?? 0), 0);
  return { query: needle, total, truncated: total >= take, groups };
}

/* ─────────────────────────── public writes ─────────────────────────── */

export async function callSupabaseWrite(call: WriteCall, config: GatewayConfig, fetchImpl: typeof fetch = fetch): Promise<{ entity: unknown; replayed: boolean }> {
  // A write never reads through the snapshot: it must see committed state.
  const ctx: Ctx = { config, fetch: fetchImpl, snapshot: new ReadSnapshot() };
  if (call.action.startsWith('transactions:')) return transactionWrite(call, ctx);
  if (call.action.startsWith('pending:')) return pendingWrite(call, ctx);
  if (call.action.startsWith('debts:')) return debtWrite(call, ctx);
  if (call.action.startsWith('clients:')) return clientWrite(call, ctx);
  if (call.action.startsWith('invoices:')) return invoiceWrite(call, ctx);
  if (call.action.startsWith('recurring:')) return recurringWrite(call, ctx);
  if (['budget:update', 'car-goal:update', 'settings:update', 'workbook:setup'].includes(call.action)) return singletonWrite(call, ctx);
  throw gatewayError(400, 'invalid_action', `Supabase does not implement mutation ${call.action}.`);
}

/* ─────────────────────────── health ─────────────────────────── */

export const SUPABASE_TABLES = ['finance_entities', 'finance_idempotency', 'finance_meta'] as const;

export async function probeSupabase(config: GatewayConfig, fetchImpl: typeof fetch = fetch): Promise<{ reachable: boolean; error?: string }> {
  if (!config.supabaseUrl || !config.supabaseServiceRoleKey) {
    return { reachable: false, error: 'SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are not set on the server.' };
  }
  try {
    // Reading a known table proves the URL, the key AND the applied schema.
    await request(config, `/rest/v1/finance_meta?${qs({ select: 'key', limit: 1 })}`, { method: 'GET' }, fetchImpl);
    return { reachable: true };
  } catch (error) {
    return { reachable: false, error: error instanceof GatewayError ? error.message : String(error) };
  }
}
