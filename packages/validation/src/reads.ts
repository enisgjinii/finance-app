import { z } from 'zod';
import {
  AttachmentRefSchema,
  CurrencySchema,
  InvoiceStatusSchema,
  IsoDateSchema,
  IsoTimestampSchema,
  LabelSchema,
  LongTextSchema,
  MonthSchema,
  NonNegativeCentsSchema,
  RecordStatusSchema,
  ScopeSchema,
  TextSchema,
  TransactionTypeSchema,
  WriteSourceSchema,
} from './common.ts';

/** Read contracts: everything the gateway may return to web, mobile and MCP. */

export const TransactionSchema = z.object({
  id: z.string(),
  date: IsoDateSchema,
  account: z.string(),
  description: z.string(),
  amount: z.number().finite(),
  currency: CurrencySchema,
  type: TransactionTypeSchema,
  category: z.string(),
  scope: ScopeSchema,
  verified: z.boolean(),
  note: z.string().optional(),
  status: RecordStatusSchema.optional(),
  syncVersion: z.number().int().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  source: WriteSourceSchema.optional(),
  createdBy: z.string().optional(),
  updatedBy: z.string().optional(),
  destinationAccount: z.string().optional(),
  destinationAmount: z.number().finite().optional(),
  destinationCurrency: CurrencySchema.optional(),
  appliedRate: z.number().finite().optional(),
  client: z.string().optional(),
  project: z.string().optional(),
  attachment: AttachmentRefSchema.optional(),
  legacy: z.boolean().optional(),
});

export const AccountSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  source: z.string(),
  balanceCents: z.number().int(),
  currency: CurrencySchema,
  includeInTotal: z.boolean(),
  status: z.string(),
  notes: z.string().optional(),
});

export const PendingPaymentSchema = z.object({
  id: z.string(),
  client: z.string(),
  amountCents: z.number().int(),
  currency: CurrencySchema,
  status: z.string(),
  addedAt: IsoDateSchema,
  note: z.string().optional(),
  daysWaiting: z.number().int().min(0),
  priority: z.string(),
  dueDate: IsoDateSchema.optional(),
  account: z.string().optional(),
  clientId: z.string().optional(),
  project: z.string().optional(),
  linkedTransactionId: z.string().optional(),
  syncVersion: z.number().int().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  source: WriteSourceSchema.optional(),
  createdBy: z.string().optional(),
  updatedBy: z.string().optional(),
  legacy: z.boolean().optional(),
});

export const DebtPaymentSchema = z.object({
  id: z.string(),
  amountCents: NonNegativeCentsSchema,
  paidOn: IsoDateSchema,
  note: z.string().optional(),
  linkedTransactionId: z.string().optional(),
});

export const DebtSchema = z.object({
  id: z.string(),
  creditor: z.string(),
  type: z.string(),
  originalAmountCents: z.number().int(),
  remainingAmountCents: z.number().int(),
  interestRate: z.number().finite(),
  minimumPaymentCents: z.number().int(),
  dueDate: IsoDateSchema.optional(),
  status: z.string(),
  percentagePaid: z.number().finite().min(0).max(100),
  priority: z.string(),
  note: z.string().optional(),
  syncVersion: z.number().int().optional(),
  createdAt: z.string().optional(),
  updatedAt: z.string().optional(),
  source: WriteSourceSchema.optional(),
  createdBy: z.string().optional(),
  updatedBy: z.string().optional(),
  payments: z.array(DebtPaymentSchema).optional(),
  legacy: z.boolean().optional(),
});

export const BudgetCategorySchema = z.object({
  name: z.string(),
  limitCents: z.number().int(),
  spentCents: z.number().int(),
});

export const BudgetSchema = z.object({
  month: MonthSchema,
  protectedReserveCents: z.number().int(),
  categories: z.array(BudgetCategorySchema),
  syncVersion: z.number().int().optional(),
  updatedAt: z.string().optional(),
  updatedBy: z.string().optional(),
});

export const CarGoalSchema = z.object({
  currentCents: z.number().int(),
  targetCents: z.number().int(),
  minimumMonthlyCents: z.number().int(),
  projectedDate: z.string().optional(),
});

export const AnalyticsSummarySchema = z.object({
  incomeYtdCents: z.number().int(),
  freelanceContractingYtdCents: z.number().int(),
  averageSixMonthIncomeCents: z.number().int(),
  businessIncomeMonthEurCents: z.number().int().optional(),
  monthLabel: z.string(),
});

const MoneyBuckets = z.object({ EUR: z.number().int().optional(), USD: z.number().int().optional() });

export const DashboardSchema = z.object({
  asOf: IsoDateSchema,
  month: MonthSchema,
  totalBalance: MoneyBuckets,
  monthlyIncome: MoneyBuckets,
  monthlySpending: MoneyBuckets,
  previousMonthSpending: MoneyBuckets,
  netCashflow: MoneyBuckets,
  availableMoneyCents: z.number().int(),
  pendingByCurrency: MoneyBuckets,
  pendingClientCount: z.number().int().min(0),
  debtTotalCents: z.number().int(),
  debtActiveCount: z.number().int().min(0),
  carFund: CarGoalSchema,
  recentTransactions: z.array(TransactionSchema),
  analytics: AnalyticsSummarySchema,
});

export const TransactionPageSchema = z.object({
  items: z.array(TransactionSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  facets: z.object({
    accounts: z.array(z.string()),
    categories: z.array(z.string()),
    types: z.array(TransactionTypeSchema),
    months: z.array(z.string()),
  }),
});

/* ───────────────────────────── invoicing reads ───────────────────────────── */

export const InvoiceLineItemSchema = z.object({
  id: z.string(),
  description: z.string(),
  quantityMilli: z.number().int().min(0),
  unitPriceCents: z.number().int(),
  taxRateBasisPoints: z.number().int().min(0).max(10_000),
  lineTotalCents: z.number().int(),
});

export const InvoicePaymentSchema = z.object({
  id: z.string(),
  amountCents: NonNegativeCentsSchema,
  paidOn: IsoDateSchema,
  method: z.string().optional(),
  note: z.string().optional(),
  linkedTransactionId: z.string().optional(),
});

export const InvoiceSchema = z.object({
  id: z.string(),
  invoiceNumber: z.string(),
  status: InvoiceStatusSchema,
  clientId: z.string(),
  clientName: z.string(),
  clientEmail: z.string().optional(),
  clientCompany: z.string().optional(),
  clientAddress: z.string().optional(),
  currency: CurrencySchema,
  issueDate: IsoDateSchema,
  dueDate: IsoDateSchema,
  lineItems: z.array(InvoiceLineItemSchema),
  subtotalCents: z.number().int(),
  taxCents: z.number().int(),
  discountCents: z.number().int(),
  totalCents: z.number().int(),
  amountPaidCents: z.number().int(),
  remainingCents: z.number().int(),
  notes: z.string().optional(),
  paymentInstructions: z.string().optional(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  paidAt: IsoDateSchema.optional(),
  source: WriteSourceSchema,
  syncVersion: z.number().int(),
  createdBy: z.string().optional(),
  updatedBy: z.string().optional(),
  linkedTransactionId: z.string().optional(),
  payments: z.array(InvoicePaymentSchema).optional(),
  legacy: z.boolean().optional(),
});

export const InvoicePageSchema = z.object({
  items: z.array(InvoiceSchema),
  total: z.number().int().min(0),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  totals: z.object({
    billedCents: z.number().int(),
    paidCents: z.number().int(),
    outstandingCents: z.number().int(),
  }),
});

export const ClientSchema = z.object({
  id: z.string(),
  name: z.string(),
  company: z.string().optional(),
  email: z.string().optional(),
  phone: z.string().optional(),
  country: z.string().optional(),
  address: z.string().optional(),
  notes: z.string().optional(),
  defaultCurrency: CurrencySchema,
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  syncVersion: z.number().int(),
  legacy: z.boolean().optional(),
});

export const ClientSummarySchema = ClientSchema.extend({
  totalBilledCents: z.number().int(),
  totalPaidCents: z.number().int(),
  outstandingCents: z.number().int(),
  lifetimeRevenueCents: z.number().int(),
  invoiceCount: z.number().int().min(0),
  latestPaymentDate: IsoDateSchema.optional(),
});

/* ───────────────────────────── recurring / settings / audit reads ───────────────────────────── */

export const RecurringRuleSchema = z.object({
  id: z.string(),
  name: LabelSchema,
  amountCents: NonNegativeCentsSchema,
  currency: CurrencySchema,
  frequency: z.enum(['weekly', 'monthly', 'quarterly', 'yearly']),
  category: z.string(),
  account: z.string(),
  scope: ScopeSchema,
  nextDueDate: IsoDateSchema,
  active: z.boolean(),
  autoCreate: z.boolean(),
  note: z.string().optional(),
  syncVersion: z.number().int(),
  createdAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
});

/**
 * Settings default to safe, complete values, so a partially populated (or
 * still empty) settings sheet yields a usable object instead of a validation
 * failure. Secrets are NOT settings — they stay in server env.
 */
export const AppSettingsSchema = z.object({
  ownerName: z.string().max(120).default(''),
  ownerEmail: z.string().max(200).default(''),
  businessName: z.string().max(160).default(''),
  businessAddress: LongTextSchema.default(''),
  businessEmail: z.string().max(200).default(''),
  businessPhone: TextSchema.max(60).default(''),
  businessTaxId: TextSchema.max(60).default(''),
  invoicePrefix: z.string().max(12).default('INV'),
  invoiceNextNumber: z.number().int().min(1).max(1_000_000_000).default(1),
  defaultCurrency: CurrencySchema.default('EUR'),
  defaultInvoiceDueDays: z.number().int().min(0).max(365).default(14),
  defaultTaxRateBasisPoints: z.number().int().min(0).max(10_000).default(0),
  accountantMonthlyCents: z.number().int().min(0).default(0),
  pensionReservePercent: z.number().min(0).max(100).default(0),
  taxReservePercent: z.number().min(0).max(100).default(0),
  driveReceiptFolderId: z.string().max(200).default(''),
  locale: z.enum(['en', 'sq']).default('en'),
  updatedAt: z.string().optional(),
  syncVersion: z.number().int().optional(),
});

export const AuditEntrySchema = z.object({
  id: z.string(),
  entityType: z.string(),
  entityId: z.string(),
  action: z.string(),
  at: IsoTimestampSchema,
  actor: z.string(),
  source: z.string(),
  requestId: z.string().optional(),
  idempotencyKey: z.string().optional(),
  previousSyncVersion: z.number().int().optional(),
  newSyncVersion: z.number().int().optional(),
  summary: z.string().optional(),
});

export const AuditPageSchema = z.object({
  items: z.array(AuditEntrySchema),
  total: z.number().int().min(0),
});

/* ───────────────────────────── analytics / forecast / search reads ───────────────────────────── */

const BreakdownEntrySchema = z.object({
  label: z.string(),
  amountCents: z.number().int(),
  sharePercent: z.number().finite(),
  count: z.number().int().min(0),
});

const RollingWindowSchema = z.object({
  days: z.number().int().min(1),
  incomeCents: z.number().int(),
  spendingCents: z.number().int(),
  netCents: z.number().int(),
});

const ReceivablesSchema = z.object({
  outstandingCents: z.number().int(),
  overdueCents: z.number().int(),
  upcomingCents: z.number().int(),
  overdueCount: z.number().int().min(0),
  upcomingCount: z.number().int().min(0),
});

const BudgetUtilizationSchema = z.object({
  name: z.string(),
  limitCents: z.number().int(),
  spentCents: z.number().int(),
  remainingCents: z.number().int(),
  utilizationPercent: z.number().finite(),
  overBudget: z.boolean(),
});

export const AnalyticsSchema = z.object({
  asOf: IsoDateSchema,
  month: MonthSchema,
  currency: CurrencySchema,
  ytd: z.object({
    incomeCents: z.number().int(),
    expenseCents: z.number().int(),
    netCents: z.number().int(),
    savingsRatePercent: z.number().finite(),
  }),
  rolling: z.array(RollingWindowSchema),
  averages: z.object({
    monthlyIncomeCents: z.number().int(),
    monthlySpendingCents: z.number().int(),
    periods: z.number().int().min(1),
  }),
  receivables: ReceivablesSchema,
  receivablesAging: z.object({
    current: z.number().int(),
    d1to30: z.number().int(),
    d31to60: z.number().int(),
    d60plus: z.number().int(),
  }),
  totalDebtRemainingCents: z.number().int(),
  activeDebtCount: z.number().int().min(0),
  budget: z.object({ categories: z.array(BudgetUtilizationSchema), total: BudgetUtilizationSchema }),
  cashRunwayMonths: z.number().nullable(),
  projectedEndOfMonthCents: z.number().int(),
  carGoal: z.object({
    currentCents: z.number().int(),
    targetCents: z.number().int(),
    remainingCents: z.number().int(),
    percent: z.number().finite(),
    monthsRemaining: z.number().int().nullable(),
    estimatedMonth: z.string().nullable(),
  }),
  incomeByClient: z.array(BreakdownEntrySchema),
  incomeByProject: z.array(BreakdownEntrySchema),
  expenseByCategory: z.array(BreakdownEntrySchema),
});

const ForecastItemSchema = z.object({
  label: z.string(),
  date: IsoDateSchema,
  amountCents: z.number().int(),
  currency: CurrencySchema,
  kind: z.enum(['known', 'estimated']),
  category: z.enum(['inflow', 'outflow']),
  source: z.enum(['pending', 'invoice', 'recurring', 'average']),
});

const ForecastHorizonSchema = z.object({
  days: z.number().int().min(1),
  startDate: IsoDateSchema,
  endDate: IsoDateSchema,
  knownInflowCents: z.number().int(),
  estimatedInflowCents: z.number().int(),
  knownOutflowCents: z.number().int(),
  estimatedOutflowCents: z.number().int(),
  projectedBalanceCents: z.number().int(),
  confidence: z.number().min(0).max(100),
  estimatedSharePercent: z.number().min(0).max(100),
  items: z.array(ForecastItemSchema),
});

export const ForecastSchema = z.object({
  asOf: IsoDateSchema,
  currency: CurrencySchema,
  startingBalanceCents: z.number().int(),
  horizons: z.array(ForecastHorizonSchema),
});

const SearchHitSchema = z.object({
  kind: z.enum(['transaction', 'invoice', 'pending', 'debt', 'client', 'account']),
  id: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  amountCents: z.number().int().optional(),
  currency: CurrencySchema.optional(),
  date: z.string().optional(),
  /** Route the web app can open, e.g. `/transactions?search=…`. */
  href: z.string().optional(),
});

export const SearchResultSchema = z.object({
  query: z.string(),
  total: z.number().int().min(0),
  truncated: z.boolean(),
  groups: z.array(z.object({ kind: z.enum(['transaction', 'invoice', 'pending', 'debt', 'client', 'account']), items: z.array(SearchHitSchema) })),
});

export const OverviewSchema = z.object({
  asOf: IsoDateSchema,
  month: MonthSchema,
  balances: z.object({ EUR: z.number().int().optional(), USD: z.number().int().optional() }),
  availableMoneyCents: z.number().int(),
  monthlyIncomeCents: z.number().int(),
  monthlySpendingCents: z.number().int(),
  monthlyNetCents: z.number().int(),
  pendingReceivables: z.object({ EUR: z.number().int().optional(), USD: z.number().int().optional() }),
  pendingClientCount: z.number().int().min(0),
  debtRemainingCents: z.number().int(),
  carGoal: CarGoalSchema,
  budgetHealth: z.object({
    limitCents: z.number().int(),
    spentCents: z.number().int(),
    utilizationPercent: z.number().finite(),
    overBudget: z.boolean(),
  }),
  writeCapability: z.object({
    enabled: z.boolean(),
    reason: z.string().optional(),
  }),
});

export const CarGoalWriteSchema = z.object({
  targetCents: z.number().int().min(0).optional(),
  minimumMonthlyCents: z.number().int().min(0).optional(),
  expectedSyncVersion: z.number().int().min(0).optional(),
  idempotencyKey: z.string().optional(),
});

export const WriteBlockedSchema = z.object({
  ok: z.literal(false),
  code: z.literal('writes_disabled'),
  message: z.string(),
  reason: z.string().optional(),
});

export const ServiceHealthSchema = z.object({
  writesEnabled: z.boolean(),
  writeBlockReason: z.string().optional(),
  authConfigured: z.boolean(),
  financeConfigured: z.boolean(),
  backend: z.enum(['apps-script', 'supabase']).optional(),
  ownerEmail: z.string().optional(),
  appSheets: z.array(z.object({ name: z.string(), exists: z.boolean(), managed: z.boolean() })),
  /** Present only when the deployment is misconfigured. */
  configProblems: z.array(z.string()).optional(),
  /**
   * Whether the deployed Apps Script answers at all, and which actions it is
   * missing. An `unknownActions` entry means the Web App deployment predates this
   * gateway — the single most common setup fault, and invisible until a screen
   * happens to need the missing action.
   */
  appsScript: z
    .object({
      reachable: z.boolean(),
      /** Human-readable reason when not reachable. */
      error: z.string().optional(),
      /** True when the deployment answers but predates this gateway. */
      outdated: z.boolean().optional(),
      /** The action the deployment did not recognise. */
      missingAction: z.string().optional(),
    })
    .optional(),
  supabase: z.object({ reachable: z.boolean(), error: z.string().optional() }).optional(),
});

/**
 * Owner-safe MCP integration metadata for the web "AI & MCP" dashboard.
 *
 * Every field is derived, non-secret metadata. It intentionally carries NO
 * bearer token, NO secret hash and NO raw `MCP_CLIENTS` string: the browser is
 * never able to reconstruct or self-escalate a credential from this payload.
 * `clients` lists only public client ids and their scopes.
 */
export const McpStatusSchema = z.object({
  /** True when a shared secret or at least one registered client is configured. */
  configured: z.boolean(),
  /** Remote endpoint path, e.g. `/mcp`. */
  endpoint: z.string(),
  /** Supported transports, e.g. `streamable-http`, `stdio`. */
  transports: z.array(z.string()),
  protocolVersion: z.string(),
  environment: z.enum(['production', 'development']),
  toolCount: z.number().int().min(0),
  resourceCount: z.number().int().min(0),
  registeredClientCount: z.number().int().min(0),
  scopes: z.array(
    z.object({
      id: z.string(),
      readOnlyTools: z.number().int().min(0),
      writeTools: z.number().int().min(0),
      destructiveTools: z.number().int().min(0),
    }),
  ),
  clients: z.array(z.object({ id: z.string(), scopes: z.array(z.string()) })),
  tools: z.array(
    z.object({
      name: z.string(),
      title: z.string(),
      description: z.string(),
      scope: z.string(),
      readOnly: z.boolean(),
      destructive: z.boolean(),
    }),
  ),
  resources: z.array(
    z.object({
      uri: z.string(),
      name: z.string(),
      description: z.string(),
      mimeType: z.string(),
    }),
  ),
});

export type McpStatusWire = z.infer<typeof McpStatusSchema>;
