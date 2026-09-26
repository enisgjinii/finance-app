export type Currency = 'EUR' | 'USD';

export type TransactionType =
  | 'income'
  | 'expense'
  | 'transfer'
  | 'refund'
  | 'pending'
  | 'reconciliation'
  | 'currencyExchange'
  | 'cardHold';

/** Lifecycle of an application-managed record. Only `active` affects figures. */
export type RecordStatus = 'active' | 'void' | 'cancelled' | 'archived';

export type Scope = 'personal' | 'business' | 'mixed';

/** Who produced the write. `source` travels with every app-managed record. */
export type WriteSource = 'web' | 'mobile' | 'mcp' | 'recurring' | 'import';

export type Transaction = {
  id: string;
  date: string;
  account: string;
  description: string;
  amount: number;
  currency: Currency;
  type: TransactionType;
  category: string;
  scope: Scope;
  verified: boolean;
  note?: string;
  /** App-managed metadata. Absent on legacy ledger rows. */
  status?: RecordStatus;
  syncVersion?: number;
  createdAt?: string;
  updatedAt?: string;
  source?: WriteSource;
  createdBy?: string;
  updatedBy?: string;
  /** Transfer destination account. */
  destinationAccount?: string;
  /** Currency exchange: amount received in the destination currency. */
  destinationAmount?: number;
  destinationCurrency?: Currency;
  /** Currency exchange: the rate the user actually got. Never fetched. */
  appliedRate?: number;
  client?: string;
  project?: string;
  attachment?: AttachmentRef;
  /** Legacy-ledger rows are read-only. */
  legacy?: boolean;
};

export type AttachmentRef = {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt: string;
};

export type AccountType = 'Bank' | 'Card' | 'Cash' | 'External' | 'Digital' | 'Other';

export type Account = {
  id: string;
  name: string;
  type: string;
  source: string;
  balanceCents: number;
  currency: Currency;
  includeInTotal: boolean;
  status: string;
  notes?: string;
};

export type PendingStatus = 'open' | 'paid' | 'cancelled';

export type PendingPayment = {
  id: string;
  client: string;
  amountCents: number;
  currency: Currency;
  status: string;
  addedAt: string;
  note?: string;
  daysWaiting: number;
  priority: string;
  /** Optional due date used by the forecast and receivables aging. */
  dueDate?: string;
  account?: string;
  clientId?: string;
  project?: string;
  /** Transaction created by mark-paid, so it can never be created twice. */
  linkedTransactionId?: string;
  syncVersion?: number;
  createdAt?: string;
  updatedAt?: string;
  source?: WriteSource;
  createdBy?: string;
  updatedBy?: string;
  legacy?: boolean;
};

export type DebtStatus = 'active' | 'closed' | 'cancelled';

/**
 * A debt is EUR-denominated by design.
 *
 * Neither `Borxhet` (legacy, read-only) nor `Finance Debt v1` has a currency
 * column, so there is nothing to read and inventing one would mean a lying
 * field. Amounts are therefore always formatted as EUR. Supporting a second
 * currency needs a new app sheet version with a `Valuta` column and a
 * migration — see docs/sheet-map.md.
 */
export const DEBT_CURRENCY = 'EUR' as const;

export type Debt = {
  id: string;
  creditor: string;
  type: string;
  originalAmountCents: number;
  remainingAmountCents: number;
  interestRate: number;
  minimumPaymentCents: number;
  dueDate?: string;
  status: string;
  percentagePaid: number;
  priority: string;
  note?: string;
  syncVersion?: number;
  createdAt?: string;
  updatedAt?: string;
  source?: WriteSource;
  createdBy?: string;
  updatedBy?: string;
  /** App-managed payment rows keep the full settlement history. */
  payments?: DebtPayment[];
  legacy?: boolean;
};

export type DebtPayment = {
  id: string;
  amountCents: number;
  paidOn: string;
  note?: string;
  /** Transaction created for the settlement, when one was generated. */
  linkedTransactionId?: string;
};

export type BudgetCategory = {
  name: string;
  limitCents: number;
  spentCents: number;
};

export type Budget = {
  month: string;
  protectedReserveCents: number;
  categories: BudgetCategory[];
  syncVersion?: number;
  updatedAt?: string;
  updatedBy?: string;
};

export type CarGoal = {
  currentCents: number;
  targetCents: number;
  minimumMonthlyCents: number;
  projectedDate?: string;
};

export type AnalyticsSummary = {
  incomeYtdCents: number;
  freelanceContractingYtdCents: number;
  averageSixMonthIncomeCents: number;
  /** Present when the deployment computes it; optional so older /exec versions stay valid. */
  businessIncomeMonthEurCents?: number;
  monthLabel: string;
};

export type Money = {
  cents: number;
  currency: Currency;
};

export type TransactionPage = {
  items: Transaction[];
  total: number;
  page: number;
  pageSize: number;
  facets: {
    accounts: string[];
    categories: string[];
    types: TransactionType[];
    months: string[];
  };
};

export type DashboardPayload = {
  asOf: string;
  month: string;
  totalBalance: Partial<Record<Currency, number>>;
  monthlyIncome: Partial<Record<Currency, number>>;
  monthlySpending: Partial<Record<Currency, number>>;
  previousMonthSpending: Partial<Record<Currency, number>>;
  netCashflow: Partial<Record<Currency, number>>;
  availableMoneyCents: number;
  pendingByCurrency: Partial<Record<Currency, number>>;
  pendingClientCount: number;
  debtTotalCents: number;
  debtActiveCount: number;
  carFund: CarGoal;
  recentTransactions: Transaction[];
  analytics: AnalyticsSummary;
};

/* ───────────────────────────── invoicing ───────────────────────────── */

export type InvoiceStatus =
  | 'draft'
  | 'sent'
  | 'viewed'
  | 'partially_paid'
  | 'paid'
  | 'overdue'
  | 'cancelled';

export type InvoiceLineItem = {
  id: string;
  description: string;
  /** Stored as a scaled integer to avoid float drift on fractional quantities. */
  quantityMilli: number;
  unitPriceCents: number;
  taxRateBasisPoints: number;
  lineTotalCents: number;
};

export type InvoicePayment = {
  id: string;
  amountCents: number;
  paidOn: string;
  method?: string;
  note?: string;
  linkedTransactionId?: string;
};

export type Invoice = {
  id: string;
  invoiceNumber: string;
  status: InvoiceStatus;
  clientId: string;
  clientName: string;
  clientEmail?: string;
  clientCompany?: string;
  clientAddress?: string;
  currency: Currency;
  issueDate: string;
  dueDate: string;
  lineItems: InvoiceLineItem[];
  subtotalCents: number;
  taxCents: number;
  discountCents: number;
  totalCents: number;
  amountPaidCents: number;
  remainingCents: number;
  notes?: string;
  paymentInstructions?: string;
  createdAt: string;
  updatedAt: string;
  paidAt?: string;
  source: WriteSource;
  syncVersion: number;
  createdBy?: string;
  updatedBy?: string;
  /** Exactly one linked income transaction for the full settlement. */
  linkedTransactionId?: string;
  payments?: InvoicePayment[];
  legacy?: boolean;
};

export type Client = {
  id: string;
  name: string;
  company?: string;
  email?: string;
  phone?: string;
  country?: string;
  address?: string;
  notes?: string;
  defaultCurrency: Currency;
  createdAt: string;
  updatedAt: string;
  syncVersion: number;
  legacy?: boolean;
};

/* ───────────────────────────── recurring ───────────────────────────── */

export type RecurrenceFrequency = 'weekly' | 'monthly' | 'yearly' | 'quarterly';

export type RecurringRule = {
  id: string;
  name: string;
  amountCents: number;
  currency: Currency;
  frequency: RecurrenceFrequency;
  category: string;
  account: string;
  scope: Scope;
  nextDueDate: string;
  active: boolean;
  /** When true, due occurrences become transactions (idempotently). */
  autoCreate: boolean;
  note?: string;
  syncVersion: number;
  createdAt: string;
  updatedAt: string;
};

/* ───────────────────────────── audit ───────────────────────────── */

export type AuditEntry = {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  at: string;
  actor: string;
  source: WriteSource | string;
  requestId?: string;
  idempotencyKey?: string;
  previousSyncVersion?: number;
  newSyncVersion?: number;
  /** Minimal, non-sensitive summary (e.g. `"2 line items, EUR 120.00"`). */
  summary?: string;
};

export type AppSettings = {
  ownerName: string;
  ownerEmail: string;
  businessName: string;
  businessAddress: string;
  businessEmail: string;
  businessPhone: string;
  businessTaxId: string;
  invoicePrefix: string;
  invoiceNextNumber: number;
  defaultCurrency: Currency;
  defaultInvoiceDueDays: number;
  defaultTaxRateBasisPoints: number;
  accountantMonthlyCents: number;
  pensionReservePercent: number;
  taxReservePercent: number;
  driveReceiptFolderId: string;
  locale: 'en' | 'sq';
  updatedAt?: string;
  syncVersion?: number;
};
