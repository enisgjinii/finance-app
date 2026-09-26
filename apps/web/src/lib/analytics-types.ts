/** The shape the gateway's `/analytics-live` endpoint returns. */
export type AnalyticsSummaryLike = {
  asOf: string;
  month: string;
  currency: 'EUR' | 'USD';
  ytd: { incomeCents: number; expenseCents: number; netCents: number; savingsRatePercent: number };
  rolling: { days: number; incomeCents: number; spendingCents: number; netCents: number }[];
  averages: { monthlyIncomeCents: number; monthlySpendingCents: number; periods: number };
  receivables: { outstandingCents: number; overdueCents: number; upcomingCents: number; overdueCount: number; upcomingCount: number };
  receivablesAging: { current: number; d1to30: number; d31to60: number; d60plus: number };
  totalDebtRemainingCents: number;
  activeDebtCount: number;
  budget: { categories: BudgetUtilization[]; total: BudgetUtilization };
  cashRunwayMonths: number | null;
  projectedEndOfMonthCents: number;
  carGoal: { currentCents: number; targetCents: number; remainingCents: number; percent: number; monthsRemaining: number | null; estimatedMonth: string | null };
  incomeByClient: Breakdown[];
  incomeByProject: Breakdown[];
  expenseByCategory: Breakdown[];
};

export type BudgetUtilization = {
  name: string;
  limitCents: number;
  spentCents: number;
  remainingCents: number;
  utilizationPercent: number;
  overBudget: boolean;
};

export type Breakdown = { label: string; amountCents: number; sharePercent: number; count: number };

export type ForecastHorizonLike = {
  days: number;
  startDate: string;
  endDate: string;
  knownInflowCents: number;
  estimatedInflowCents: number;
  knownOutflowCents: number;
  estimatedOutflowCents: number;
  projectedBalanceCents: number;
  confidence: number;
  estimatedSharePercent: number;
  items: { label: string; date: string; amountCents: number; currency: 'EUR' | 'USD'; kind: 'known' | 'estimated'; category: 'inflow' | 'outflow'; source: string }[];
};

export type ForecastLike = { asOf: string; currency: 'EUR' | 'USD'; startingBalanceCents: number; horizons: ForecastHorizonLike[] };

export type OverviewLike = {
  asOf: string;
  month: string;
  balances: { EUR?: number; USD?: number };
  availableMoneyCents: number;
  monthlyIncomeCents: number;
  monthlySpendingCents: number;
  monthlyNetCents: number;
  pendingReceivables: { EUR?: number; USD?: number };
  pendingClientCount: number;
  debtRemainingCents: number;
  carGoal: { currentCents: number; targetCents: number; minimumMonthlyCents: number; projectedDate?: string };
  budgetHealth: { limitCents: number; spentCents: number; utilizationPercent: number; overBudget: boolean };
  writeCapability: { enabled: boolean; reason?: string };
};

export type SearchGroupLike = { kind: string; items: SearchHitLike[] };
export type SearchHitLike = {
  kind: string;
  id: string;
  title: string;
  subtitle?: string;
  amountCents?: number;
  currency?: 'EUR' | 'USD';
  date?: string;
};
export type SearchResultLike = { query: string; total: number; truncated: boolean; groups: SearchGroupLike[] };

export type HealthLike = {
  writesEnabled: boolean;
  writeBlockReason?: string;
  authConfigured: boolean;
  financeConfigured: boolean;
  ownerEmail?: string;
  appSheets: { name: string; exists: boolean; managed: boolean }[];
  configProblems?: string[];
};

export type AuditEntryLike = {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  at: string;
  actor: string;
  source: string;
  requestId?: string;
  summary?: string;
  previousSyncVersion?: number;
  newSyncVersion?: number;
};
