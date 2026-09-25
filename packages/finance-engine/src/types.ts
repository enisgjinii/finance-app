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

export type Scope = 'personal' | 'business' | 'mixed';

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
};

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
