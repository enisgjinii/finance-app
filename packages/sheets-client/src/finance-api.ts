import {
  AccountSchema,
  AnalyticsSchema,
  ApiErrorSchema,
  AuditPageSchema,
  BudgetSchema,
  CarGoalSchema,
  ClientSchema,
  CreateClientRequestSchema,
  CreateDebtRequestSchema,
  CreateInvoiceRequestSchema,
  CreatePendingPaymentRequestSchema,
  CreateRecurringRuleRequestSchema,
  CreateTransactionRequestSchema,
  DashboardSchema,
  DebtSchema,
  ForecastSchema,
  InvoicePageSchema,
  InvoiceSchema,
  McpStatusSchema,
  OverviewSchema,
  PendingPaymentSchema,
  ReadEnvelopes,
  RecurringRuleSchema,
  SearchResultSchema,
  ServiceHealthSchema,
  AppSettingsSchema,
  TransactionPageSchema,
  TransactionSchema,
  UpdateBudgetRequestSchema,
  UpdateCarGoalRequestSchema,
  UpdateClientRequestSchema,
  UpdateDebtRequestSchema,
  UpdateInvoiceRequestSchema,
  UpdatePendingPaymentRequestSchema,
  UpdateRecurringRuleRequestSchema,
  UpdateSettingsRequestSchema,
  UpdateTransactionRequestSchema,
  WRITE_RESPONSE_SCHEMAS,
  type ErrorCode,
  type WriteActionKey,
} from '@finance/validation';
import type {
  Account,
  AuditEntry,
  Budget,
  CarGoal,
  Client,
  Debt,
  Invoice,
  PendingPayment,
  RecurringRule,
  Transaction,
  TransactionPage,
} from '@finance/engine';
import { FinanceApiError } from './errors.ts';
import type { Transport, Validator } from './transport.ts';
import { z } from 'zod';

const Items = <T extends z.ZodTypeAny>(item: T) => z.object({ items: z.array(item) });

/* ─────────────────────────── response handling ─────────────────────────── */

type ErrorBody = { ok?: boolean; error?: unknown };

const throwWireError = (error: unknown, status?: number): never => {
  const parsed = ApiErrorSchema.partial().safeParse(error);
  throw FinanceApiError.fromWire(
    parsed.success
      ? { code: parsed.data.code as ErrorCode, message: parsed.data.message ?? 'The request failed.', fieldErrors: parsed.data.fieldErrors, requestId: parsed.data.requestId }
      : { code: 'internal', message: 'The request failed.' },
    status,
  );
};

/** The gateway wraps every successful read in `{ ok: true, data }`. */
const unwrap = (raw: unknown, what: string): unknown => {
  const body = raw as { ok?: boolean; data?: unknown } | null;
  if (body && body.ok === false) throwWireError((body as ErrorBody).error, 400);
  if (!body || body.ok !== true || body.data === undefined) {
    throw new FinanceApiError('invalid_response', `The ${what} response did not match the expected contract.`);
  }
  return body.data;
};

const parse = <T>(schema: Validator<T>, raw: unknown, what: string): T => {
  try {
    return schema.parse(raw);
  } catch (error) {
    if (error instanceof FinanceApiError) throw error;
    throw new FinanceApiError('invalid_response', `The ${what} payload did not match the expected contract.`);
  }
};

/**
 * Read: unwrap the envelope, then validate the payload.
 *
 * `upstreamKey` is set only for reads that pass straight through from Apps
 * Script, so their upstream envelope is validated too. Gateway-derived reads
 * (overview/analytics/forecast/search) have no upstream envelope and are
 * validated by their own schema alone.
 */
const read = <T>(transport: Transport, segment: string, schema: Validator<T>, upstreamKey: keyof typeof ReadEnvelopes | null, params?: Record<string, string | number | undefined>): Promise<T> =>
  transport.read(segment, params).then((raw) => {
    const data = unwrap(raw, segment);
    if (upstreamKey) {
      const envelope = ReadEnvelopes[upstreamKey] as Validator<{ ok: boolean; data?: unknown }>;
      if (!envelope.safeParse({ ok: true, data }).success) {
        throw new FinanceApiError('invalid_response', `The ${segment} response did not match the expected contract.`);
      }
    }
    return parse(schema, data, segment);
  });

/** Write: validate the request on the way out, the entity on the way back. */
const write = <TReq, TRes>(
  transport: Transport,
  action: WriteActionKey,
  requestSchema: Validator<TReq>,
  entityId: string | undefined,
  body: Record<string, unknown>,
): Promise<TRes> =>
  Promise.resolve().then(() => {
  const candidate = entityId ? { ...body, id: entityId } : body;
  const checked = requestSchema.safeParse(candidate);
  if (!checked.success) {
    throw new FinanceApiError('validation_failed', String((checked.error.issues[0] as { message?: string } | undefined)?.message ?? 'The request is not valid.'), {
      fieldErrors: checked.error.issues.map((issue) => {
        const typed = issue as { path?: unknown[]; message?: string };
        return { path: (typed.path ?? []).map(String).join('.'), message: String(typed.message ?? 'Invalid value.') };
      }),
    });
  }
  return transport.write(action, { ...(checked.data as Record<string, unknown>), id: entityId }).then((raw) => {
    const body2 = raw as { ok?: boolean; entity?: unknown; error?: unknown } | null;
    if (body2 && body2.ok === false) throwWireError(body2.error, 400);
    if (!body2 || body2.ok !== true) {
      throw new FinanceApiError('invalid_response', `The ${action} response did not match the expected contract.`);
    }
    const responseSchema = (WRITE_RESPONSE_SCHEMAS as Record<string, Validator<unknown>>)[action];
    return parse(responseSchema as Validator<TRes>, body2.entity, action);
  });
});

export type TransactionsQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  month?: string;
  account?: string;
  category?: string;
  type?: string;
  scope?: string;
  startDate?: string;
  endDate?: string;
};

export type InvoicesQuery = { page?: number; pageSize?: number; status?: string; clientId?: string; search?: string };

export type AuditQuery = {
  limit?: number;
  /** Filter to one record's history. Applied server-side, before the limit. */
  entityId?: string;
  entityType?: string;
};

const params = (query: Record<string, unknown> = {}): Record<string, string | number | undefined> => {
  const out: Record<string, string | number | undefined> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    out[key] = typeof value === 'number' ? value : String(value);
  }
  return out;
};

/** `{ payment, transaction }` style mutation payloads. */
const withTransaction = <T extends z.ZodTypeAny>(entity: T) => z.object({ entity: entity, transaction: TransactionSchema.nullable() });
const plain = <T extends z.ZodTypeAny>(entity: T) => entity;

const MARK_PAID = z.object({ createTransaction: z.boolean().default(true) });
/**
 * The optimistic-concurrency guard, mirroring `Common` in @finance/validation.
 *
 * It is repeated here on purpose: this client validates the request with its own
 * schema before sending, and a schema that omits the field would silently STRIP
 * it — the write would then be applied against whatever version the server sees
 * and the guard would never fire.
 */
const Versioned = { expectedSyncVersion: z.number().int().min(0).optional() };
const Idempotent = { idempotencyKey: z.string().min(8).max(128).optional() };

const CLOSE = z.object({ ...Versioned, ...Idempotent });
const CANCEL = z.object({ reason: z.string().max(500).optional(), ...Versioned, ...Idempotent });
const VOID = z.object({ reason: z.string().max(500).optional(), ...Versioned, ...Idempotent });
const ATTACH = z.object({ fileId: z.string().min(1).max(400), ...Versioned, ...Idempotent });
const DUPLICATE = z.object({
  clientId: z.string().max(64).optional(),
  clientName: z.string().max(120).optional(),
  issueDate: z.string().max(40).optional(),
  dueDate: z.string().max(40).optional(),
});
const SETUP = z.object({});

const RecordDebtPayment = CreateDebtRequestSchema.pick({ expectedSyncVersion: true }).extend({ amountCents: z.number().int().min(1), paidOn: z.string().max(40).optional(), note: z.string().max(500).optional(), createTransaction: z.boolean().default(false), account: z.string().max(120).optional() });
const RecordInvoicePayment = CreateInvoiceRequestSchema.pick({ expectedSyncVersion: true }).extend({ amountCents: z.number().int().min(1), paidOn: z.string().max(40).optional(), method: z.string().max(60).optional(), note: z.string().max(500).optional(), createTransaction: z.boolean().default(true), account: z.string().max(120).optional() });

export type FinanceApi = ReturnType<typeof createFinanceApi>;

/**
 * The single client used by web, mobile and MCP. Every response is validated
 * before it is returned and every request is validated before it is sent, so
 * no caller ever parses raw JSON.
 */
export function createFinanceApi(transport: Transport) {
  return {
    dashboard: {
      get: () => read(transport, 'dashboard', DashboardSchema, 'dashboard'),
    },
    transactions: {
      list: (query: TransactionsQuery = {}): Promise<TransactionPage> =>
        read(transport, 'transactions', TransactionPageSchema, 'transactions', params({ page: 1, pageSize: 50, ...query })),
      get: (id: string): Promise<Transaction | null> =>
        transport
          .read('transactions', params({ id, pageSize: 1 }))
          .then((raw) => {
            const data = unwrap(raw, 'transactions') as TransactionPage;
            return parse(TransactionPageSchema, data, 'transactions').items[0] ?? null;
          })
          .catch((error) => {
            if (error instanceof FinanceApiError && error.code === 'not_found') return null;
            throw error;
          }),
      create: (body: unknown) => write<unknown, Transaction>(transport, 'transactions:create', CreateTransactionRequestSchema, undefined, body as Record<string, unknown>),
      update: (id: string, body: unknown) => write<unknown, Transaction>(transport, 'transactions:update', UpdateTransactionRequestSchema, id, body as Record<string, unknown>),
      void: (id: string, body: unknown = {}) => write<unknown, Transaction>(transport, 'transactions:void', VOID, id, body as Record<string, unknown>),
      attachReceipt: (id: string, body: unknown) => write<unknown, Transaction>(transport, 'transactions:attach', ATTACH, id, body as Record<string, unknown>),
      detachReceipt: (id: string, body: unknown = {}) => write<unknown, Transaction>(transport, 'transactions:detach', CANCEL, id, body as Record<string, unknown>),
    },
    accounts: {
      list: (): Promise<Account[]> => read(transport, 'accounts', Items(AccountSchema), 'accounts').then((r) => r.items),
    },
    pending: {
      list: (): Promise<PendingPayment[]> => read(transport, 'pending', Items(PendingPaymentSchema), 'pending').then((r) => r.items),
      create: (body: unknown) => write<unknown, PendingPayment>(transport, 'pending:create', CreatePendingPaymentRequestSchema, undefined, body as Record<string, unknown>),
      update: (id: string, body: unknown) => write<unknown, PendingPayment>(transport, 'pending:update', UpdatePendingPaymentRequestSchema, id, body as Record<string, unknown>),
      markPaid: (id: string, body: unknown = {}) =>
        write<unknown, { entity: PendingPayment; transaction: Transaction | null }>(transport, 'pending:mark-paid', MARK_PAID, id, body as Record<string, unknown>),
      cancel: (id: string, body: unknown = {}) => write<unknown, PendingPayment>(transport, 'pending:cancel', CANCEL, id, body as Record<string, unknown>),
    },
    debts: {
      list: (): Promise<Debt[]> => read(transport, 'debts', Items(DebtSchema), 'debts').then((r) => r.items),
      create: (body: unknown) => write<unknown, Debt>(transport, 'debts:create', CreateDebtRequestSchema, undefined, body as Record<string, unknown>),
      update: (id: string, body: unknown) => write<unknown, Debt>(transport, 'debts:update', UpdateDebtRequestSchema, id, body as Record<string, unknown>),
      recordPayment: (id: string, body: unknown) =>
        write<unknown, { entity: Debt; transaction: Transaction | null }>(transport, 'debts:payment', RecordDebtPayment, id, body as Record<string, unknown>),
      close: (id: string, body: unknown = {}) => write<unknown, Debt>(transport, 'debts:close', CLOSE, id, body as Record<string, unknown>),
    },
    budget: {
      get: (): Promise<Budget> => read(transport, 'budget', BudgetSchema, 'budget'),
      update: (body: unknown) => write<unknown, Budget>(transport, 'budget:update', UpdateBudgetRequestSchema, undefined, body as Record<string, unknown>),
    },
    carGoal: {
      get: (): Promise<CarGoal> => read(transport, 'car-goal', CarGoalSchema, 'carGoal'),
      update: (body: unknown) => write<unknown, CarGoal>(transport, 'car-goal:update', UpdateCarGoalRequestSchema, undefined, body as Record<string, unknown>),
    },
    clients: {
      list: (): Promise<Client[]> => read(transport, 'clients', Items(ClientSchema), 'clients').then((r) => r.items),
      create: (body: unknown) => write<unknown, Client>(transport, 'clients:create', CreateClientRequestSchema, undefined, body as Record<string, unknown>),
      update: (id: string, body: unknown) => write<unknown, Client>(transport, 'clients:update', UpdateClientRequestSchema, id, body as Record<string, unknown>),
    },
    invoices: {
      list: (query: InvoicesQuery = {}) =>
        read(transport, 'invoices', InvoicePageSchema, 'invoices', params({ page: 1, pageSize: 50, ...query })),
      get: (id: string): Promise<Invoice | null> =>
        read(transport, 'invoices', InvoicePageSchema, 'invoices', params({ id, pageSize: 1 })).then((page) => page.items[0] ?? null),
      create: (body: unknown) => write<unknown, Invoice>(transport, 'invoices:create', CreateInvoiceRequestSchema, undefined, body as Record<string, unknown>),
      update: (id: string, body: unknown) => write<unknown, Invoice>(transport, 'invoices:update', UpdateInvoiceRequestSchema, id, body as Record<string, unknown>),
      recordPayment: (id: string, body: unknown) =>
        write<unknown, { entity: Invoice; transaction: Transaction | null }>(transport, 'invoices:payment', RecordInvoicePayment, id, body as Record<string, unknown>),
      cancel: (id: string, body: unknown = {}) => write<unknown, Invoice>(transport, 'invoices:cancel', CANCEL, id, body as Record<string, unknown>),
      duplicate: (id: string, body: unknown = {}) => write<unknown, Invoice>(transport, 'invoices:duplicate', DUPLICATE, id, body as Record<string, unknown>),
    },
    recurring: {
      list: (): Promise<RecurringRule[]> => read(transport, 'recurring', Items(RecurringRuleSchema), 'recurring').then((r) => r.items),
      create: (body: unknown) => write<unknown, RecurringRule>(transport, 'recurring:create', CreateRecurringRuleRequestSchema, undefined, body as Record<string, unknown>),
      update: (id: string, body: unknown) => write<unknown, RecurringRule>(transport, 'recurring:update', UpdateRecurringRuleRequestSchema, id, body as Record<string, unknown>),
    },
    settings: {
      get: () => read(transport, 'settings', AppSettingsSchema, 'settings'),
      update: (body: unknown) => write<unknown, z.infer<typeof AppSettingsSchema>>(transport, 'settings:update', UpdateSettingsRequestSchema, undefined, body as Record<string, unknown>),
    },
    audit: {
      list: (query: AuditQuery = {}): Promise<{ items: AuditEntry[]; total: number }> =>
        read(transport, 'audit', AuditPageSchema, 'audit', params(query)),
    },

    /* ── gateway-computed reads (derived from the cached upstream reads) ── */
    overview: { get: () => read(transport, 'overview', OverviewSchema, null) },
    analytics: { get: (query: Record<string, string | number | undefined> = {}) => read(transport, 'analytics-live', AnalyticsSchema, null, params(query)) },
    forecast: { get: (query: Record<string, string | number | undefined> = {}) => read(transport, 'forecast', ForecastSchema, null, params(query)) },
    search: { query: (q: string, limit?: number) => read(transport, 'search', SearchResultSchema, null, params({ q, limit })) },
    health: { get: () => read(transport, 'health', ServiceHealthSchema, null) },
    integrations: {
      mcpStatus: () => read(transport, 'integrations/mcp/status', McpStatusSchema, null),
    },
  };
}

export { Items, withTransaction, plain };
