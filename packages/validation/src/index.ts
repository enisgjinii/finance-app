import { z } from 'zod';

/** Wire contract for the Apps Script read-only API. Money crosses the boundary as INTEGER CENTS. */

export const CurrencySchema = z.enum(['EUR', 'USD']);

export const TransactionTypeSchema = z.enum([
  'income',
  'expense',
  'transfer',
  'refund',
  'pending',
  'reconciliation',
  'currencyExchange',
  'cardHold',
]);

export const ScopeSchema = z.enum(['personal', 'business', 'mixed']);

const IsoDate = z.string().regex(/^\d{4}-\d{2}(-\d{2})?$/);

export const TransactionSchema = z.object({
  id: z.string(),
  date: IsoDate,
  account: z.string(),
  description: z.string(),
  amount: z.number().finite(),
  currency: CurrencySchema,
  type: TransactionTypeSchema,
  category: z.string(),
  scope: ScopeSchema,
  verified: z.boolean(),
  note: z.string().optional(),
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
  addedAt: IsoDate,
  note: z.string().optional(),
  daysWaiting: z.number().int().min(0),
  priority: z.string(),
});

export const DebtSchema = z.object({
  id: z.string(),
  creditor: z.string(),
  type: z.string(),
  originalAmountCents: z.number().int(),
  remainingAmountCents: z.number().int(),
  interestRate: z.number().finite(),
  minimumPaymentCents: z.number().int(),
  dueDate: IsoDate.optional(),
  status: z.string(),
  percentagePaid: z.number().finite().min(0).max(100),
  priority: z.string(),
});

export const BudgetCategorySchema = z.object({
  name: z.string(),
  limitCents: z.number().int(),
  spentCents: z.number().int(),
});

export const BudgetSchema = z.object({
  month: z.string(),
  protectedReserveCents: z.number().int(),
  categories: z.array(BudgetCategorySchema),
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
  asOf: IsoDate,
  month: z.string(),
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

export const ApiErrorSchema = z.object({ code: z.string(), message: z.string() });

/** Envelope returned by every Apps Script action. */
export const EnvelopeSchema = <T extends z.ZodTypeAny>(data: T) =>
  z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true), action: z.string().optional(), data }),
    z.object({ ok: z.literal(false), action: z.string().optional(), error: ApiErrorSchema }),
  ]);

export const Envelopes = {
  dashboard: EnvelopeSchema(DashboardSchema),
  transactions: EnvelopeSchema(TransactionPageSchema),
  accounts: EnvelopeSchema(z.object({ items: z.array(AccountSchema) })),
  pending: EnvelopeSchema(z.object({ items: z.array(PendingPaymentSchema) })),
  debts: EnvelopeSchema(z.object({ items: z.array(DebtSchema) })),
  budget: EnvelopeSchema(BudgetSchema),
  carGoal: EnvelopeSchema(CarGoalSchema),
  analytics: EnvelopeSchema(AnalyticsSummarySchema),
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
export type ApiErrorWire = z.infer<typeof ApiErrorSchema>;
