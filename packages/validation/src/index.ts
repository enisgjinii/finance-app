import { z } from 'zod';
import {
  AccountSchema,
  AnalyticsSchema,
  AnalyticsSummarySchema,
  AppSettingsSchema,
  AuditEntrySchema,
  AuditPageSchema,
  BudgetSchema,
  CarGoalSchema,
  ClientSchema,
  DashboardSchema,
  DebtSchema,
  ForecastSchema,
  InvoicePageSchema,
  InvoiceSchema,
  OverviewSchema,
  PendingPaymentSchema,
  RecurringRuleSchema,
  SearchResultSchema,
  ServiceHealthSchema,
  TransactionPageSchema,
  TransactionSchema,
} from './reads.ts';
import { ApiErrorSchema } from './errors.ts';
import {
  AttachReceiptRequestSchema,
  CancelInvoiceRequestSchema,
  CancelPendingPaymentRequestSchema,
  CloseDebtRequestSchema,
  CreateClientRequestSchema,
  CreateDebtRequestSchema,
  CreateInvoiceRequestSchema,
  CreatePendingPaymentRequestSchema,
  CreateRecurringRuleRequestSchema,
  CreateTransactionRequestSchema,
  DetachReceiptRequestSchema,
  DuplicateInvoiceRequestSchema,
  IdempotencyKeySchema,
  MarkPendingPaidRequestSchema,
  RecordDebtPaymentRequestSchema,
  RecordInvoicePaymentRequestSchema,
  UpdateBudgetRequestSchema,
  UpdateCarGoalRequestSchema,
  UpdateDebtRequestSchema,
  UpdateClientRequestSchema,
  UpdateInvoiceRequestSchema,
  UpdatePendingPaymentRequestSchema,
  UpdateRecurringRuleRequestSchema,
  UpdateSettingsRequestSchema,
  UpdateTransactionRequestSchema,
  VoidTransactionRequestSchema,
} from './mutations.ts';

export * from './common.ts';
export * from './reads.ts';
export * from './mutations.ts';
export * from './errors.ts';

/** Envelope returned by every Apps Script action. */
export const EnvelopeSchema = <T extends z.ZodTypeAny>(data: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), action: z.string().optional(), data }),
    z.object({ ok: z.literal(false), action: z.string().optional(), error: ApiErrorSchema.partial() }),
  ]);

/** Read action → data schema. Used to validate every Apps Script response. */
export const ReadEnvelopes = {
  dashboard: EnvelopeSchema(DashboardSchema),
  transactions: EnvelopeSchema(TransactionPageSchema),
  accounts: EnvelopeSchema(z.object({ items: z.array(AccountSchema) })),
  pending: EnvelopeSchema(z.object({ items: z.array(PendingPaymentSchema) })),
  debts: EnvelopeSchema(z.object({ items: z.array(DebtSchema) })),
  budget: EnvelopeSchema(BudgetSchema),
  carGoal: EnvelopeSchema(CarGoalSchema),
  analytics: EnvelopeSchema(AnalyticsSummarySchema),
  clients: EnvelopeSchema(z.object({ items: z.array(ClientSchema) })),
  invoices: EnvelopeSchema(InvoicePageSchema),
  recurring: EnvelopeSchema(z.object({ items: z.array(RecurringRuleSchema) })),
  settings: EnvelopeSchema(AppSettingsSchema),
  audit: EnvelopeSchema(AuditPageSchema),
} as const;

export type ReadEnvelopeKey = keyof typeof ReadEnvelopes;

/** Gateway REST path → the Apps Script read action it forwards to. */
export const READ_ACTIONS: Record<string, string> = {
  dashboard: 'getDashboard',
  transactions: 'getTransactions',
  accounts: 'getAccounts',
  pending: 'getPendingPayments',
  debts: 'getDebts',
  budget: 'getBudget',
  'car-goal': 'getCarGoal',
  analytics: 'getAnalyticsSummary',
  clients: 'getClients',
  invoices: 'getInvoices',
  recurring: 'getRecurring',
  settings: 'getSettings',
  audit: 'getAuditLog',
};

/**
 * Gateway REST mutation path → Apps Script write action. The gateway is the
 * only place that knows these; UI and MCP clients see REST paths only.
 */
export const WRITE_ACTIONS: Record<string, string> = {
  'transactions:create': 'createTransaction',
  'transactions:update': 'updateTransaction',
  'transactions:void': 'voidTransaction',
  'transactions:attach': 'attachReceipt',
  'transactions:detach': 'detachReceipt',
  'pending:create': 'createPendingPayment',
  'pending:update': 'updatePendingPayment',
  'pending:mark-paid': 'markPendingPaid',
  'pending:cancel': 'cancelPendingPayment',
  'debts:create': 'createDebt',
  'debts:update': 'updateDebt',
  'debts:payment': 'recordDebtPayment',
  'debts:close': 'closeDebt',
  'budget:update': 'updateBudget',
  'car-goal:update': 'updateCarGoal',
  'clients:create': 'createClient',
  'clients:update': 'updateClient',
  'invoices:create': 'createInvoice',
  'invoices:update': 'updateInvoice',
  'invoices:payment': 'recordInvoicePayment',
  'invoices:cancel': 'cancelInvoice',
  'invoices:duplicate': 'duplicateInvoice',
  'recurring:create': 'createRecurringRule',
  'recurring:update': 'updateRecurringRule',
  'settings:update': 'updateSettings',
  'workbook:setup': 'setupWorkbook',
};

export type WriteActionKey = keyof typeof WRITE_ACTIONS;

/** Request body schema per write action, applied by the gateway before routing. */
export const WRITE_REQUEST_SCHEMAS = {
  'transactions:create': CreateTransactionRequestSchema,
  'transactions:update': UpdateTransactionRequestSchema,
  'transactions:void': VoidTransactionRequestSchema,
  'transactions:attach': AttachReceiptRequestSchema,
  'transactions:detach': DetachReceiptRequestSchema,
  'pending:create': CreatePendingPaymentRequestSchema,
  'pending:update': UpdatePendingPaymentRequestSchema,
  'pending:mark-paid': MarkPendingPaidRequestSchema,
  'pending:cancel': CancelPendingPaymentRequestSchema,
  'debts:create': CreateDebtRequestSchema,
  'debts:update': UpdateDebtRequestSchema,
  'debts:payment': RecordDebtPaymentRequestSchema,
  'debts:close': CloseDebtRequestSchema,
  'budget:update': UpdateBudgetRequestSchema,
  'car-goal:update': UpdateCarGoalRequestSchema,
  'clients:create': CreateClientRequestSchema,
  'clients:update': UpdateClientRequestSchema,
  'invoices:create': CreateInvoiceRequestSchema,
  'invoices:update': UpdateInvoiceRequestSchema,
  'invoices:payment': RecordInvoicePaymentRequestSchema,
  'invoices:cancel': CancelInvoiceRequestSchema,
  'invoices:duplicate': DuplicateInvoiceRequestSchema,
  'recurring:create': CreateRecurringRuleRequestSchema,
  'recurring:update': UpdateRecurringRuleRequestSchema,
  'settings:update': UpdateSettingsRequestSchema,
  'workbook:setup': z.object({ idempotencyKey: IdempotencyKeySchema.optional() }),
} as const;

/** Response data schema per write action. */
export const WRITE_RESPONSE_SCHEMAS = {
  'transactions:create': TransactionSchema,
  'transactions:update': TransactionSchema,
  'transactions:void': TransactionSchema,
  'transactions:attach': TransactionSchema,
  'transactions:detach': TransactionSchema,
  'pending:create': PendingPaymentSchema,
  'pending:update': PendingPaymentSchema,
  'pending:mark-paid': z.object({ entity: PendingPaymentSchema, transaction: TransactionSchema.nullable() }),
  'pending:cancel': PendingPaymentSchema,
  'debts:create': DebtSchema,
  'debts:update': DebtSchema,
  'debts:payment': z.object({ entity: DebtSchema, transaction: TransactionSchema.nullable() }),
  'debts:close': DebtSchema,
  'budget:update': BudgetSchema,
  'car-goal:update': CarGoalSchema,
  'clients:create': ClientSchema,
  'clients:update': ClientSchema,
  'invoices:create': InvoiceSchema,
  'invoices:update': InvoiceSchema,
  'invoices:payment': z.object({ entity: InvoiceSchema, transaction: TransactionSchema.nullable() }),
  'invoices:cancel': InvoiceSchema,
  'invoices:duplicate': InvoiceSchema,
  'recurring:create': RecurringRuleSchema,
  'recurring:update': RecurringRuleSchema,
  'settings:update': AppSettingsSchema,
  'workbook:setup': z.object({ created: z.array(z.string()), existing: z.array(z.string()) }),
} as const;

export type WriteResponseSchemaKey = keyof typeof WRITE_RESPONSE_SCHEMAS;

/**
 * Cache keys the gateway computes itself from one or more Apps Script reads.
 * They are never upstream actions, but they are still cached and must be
 * invalidated by the writes that affect them.
 */
export const DERIVED_SEGMENTS = ['overview', 'search', 'forecast', 'analytics-live', 'clients-summary'] as const;

export type DerivedSegment = (typeof DERIVED_SEGMENTS)[number];

/** Every cacheable gateway read key, upstream-backed or derived. */
export const CACHEABLE_SEGMENTS: readonly string[] = [...Object.keys(READ_ACTIONS), ...DERIVED_SEGMENTS];

/**
 * Which read cache keys a successful write invalidates. Applied by the gateway
 * after a 2xx from Apps Script, so a user never sees stale figures after a
 * successful write.
 */
export const WRITE_INVALIDATES: Record<string, string[]> = {
  'transactions:create': ['dashboard', 'transactions', 'analytics', 'budget', 'accounts', 'search', 'forecast', 'overview', 'analytics-live'],
  'transactions:update': ['dashboard', 'transactions', 'analytics', 'budget', 'search', 'forecast', 'overview', 'analytics-live'],
  'transactions:void': ['dashboard', 'transactions', 'analytics', 'budget', 'search', 'forecast', 'overview', 'analytics-live'],
  'transactions:attach': ['transactions', 'dashboard', 'search', 'overview'],
  'transactions:detach': ['transactions', 'dashboard', 'search', 'overview'],
  'pending:create': ['pending', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'pending:update': ['pending', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'pending:mark-paid': ['pending', 'dashboard', 'transactions', 'analytics', 'accounts', 'forecast', 'search', 'overview', 'analytics-live'],
  'pending:cancel': ['pending', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'debts:create': ['debts', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'debts:update': ['debts', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'debts:payment': ['debts', 'dashboard', 'transactions', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'debts:close': ['debts', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'budget:update': ['budget', 'dashboard', 'analytics', 'car-goal', 'overview', 'analytics-live'],
  'car-goal:update': ['car-goal', 'dashboard', 'budget', 'overview', 'analytics-live'],
  'clients:create': ['clients', 'clients-summary', 'search'],
  'clients:update': ['clients', 'clients-summary', 'invoices', 'search'],
  'invoices:create': ['invoices', 'clients', 'search', 'dashboard', 'analytics', 'forecast', 'overview', 'analytics-live'],
  'invoices:update': ['invoices', 'clients', 'search', 'analytics', 'forecast'],
  'invoices:payment': ['invoices', 'clients', 'transactions', 'dashboard', 'analytics', 'forecast', 'search', 'overview', 'analytics-live'],
  'invoices:cancel': ['invoices', 'clients', 'analytics', 'forecast', 'search'],
  'invoices:duplicate': ['invoices', 'clients', 'search'],
  'recurring:create': ['recurring', 'forecast'],
  'recurring:update': ['recurring', 'forecast'],
  'settings:update': ['settings', 'invoices', 'car-goal', 'budget'],
  'workbook:setup': ['settings', 'audit'],
};

export type DashboardWire = z.infer<typeof DashboardSchema>;
export type TransactionWire = z.infer<typeof TransactionSchema>;
export type AccountWire = z.infer<typeof AccountSchema>;
export type PendingWire = z.infer<typeof PendingPaymentSchema>;
export type DebtWire = z.infer<typeof DebtSchema>;
export type BudgetWire = z.infer<typeof BudgetSchema>;
export type CarGoalWire = z.infer<typeof CarGoalSchema>;
export type AnalyticsWire = z.infer<typeof AnalyticsSummarySchema>;
export type TransactionPageWire = z.infer<typeof TransactionPageSchema>;
export type InvoiceWire = z.infer<typeof InvoiceSchema>;
export type InvoicePageWire = z.infer<typeof InvoicePageSchema>;
export type ClientWire = z.infer<typeof ClientSchema>;
export type RecurringWire = z.infer<typeof RecurringRuleSchema>;
export type SettingsWire = z.infer<typeof AppSettingsSchema>;
export type AuditEntryWire = z.infer<typeof AuditEntrySchema>;
export type AnalyticsPayloadWire = z.infer<typeof AnalyticsSchema>;
export type ForecastWire = z.infer<typeof ForecastSchema>;
export type SearchResultWire = z.infer<typeof SearchResultSchema>;
export type OverviewWire = z.infer<typeof OverviewSchema>;
export type ServiceHealthWire = z.infer<typeof ServiceHealthSchema>;
