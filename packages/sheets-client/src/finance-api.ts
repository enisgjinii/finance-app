import { Envelopes, type ApiErrorWire } from '@finance/validation';
import type {
  Account,
  AnalyticsSummary,
  Budget,
  CarGoal,
  DashboardPayload,
  Debt,
  PendingPayment,
  Transaction,
  TransactionPage,
  TransactionType,
} from '@finance/engine';
import { FinanceApiError, type FinanceApiErrorCode } from './errors.ts';

/** Internal action names. UI code must never reference these. */
type ActionName =
  | 'getDashboard'
  | 'getTransactions'
  | 'getAccounts'
  | 'getPendingPayments'
  | 'getDebts'
  | 'getBudget'
  | 'getCarGoal'
  | 'getAnalyticsSummary';

export type Transport = {
  /** Must resolve with the raw (unvalidated) response envelope for an action. */
  request(action: ActionName, params?: Record<string, string | number>): Promise<unknown>;
};

export type TransactionsQuery = {
  page?: number;
  pageSize?: number;
  search?: string;
  month?: string;
  account?: string;
  category?: string;
  type?: TransactionType;
};

/** Compile-time guards: wire shapes must stay assignable to engine domain types. */
const _domainCompat = {
  dashboard: (v: DashboardPayload) => v,
  txPage: (v: TransactionPage) => v,
  account: (v: Account) => v,
  pending: (v: PendingPayment) => v,
  debt: (v: Debt) => v,
  budget: (v: Budget) => v,
  carGoal: (v: CarGoal) => v,
  analytics: (v: AnalyticsSummary) => v,
  tx: (v: Transaction) => v,
};
void _domainCompat;

function unwrap<T>(envelope: unknown, envelopeSchema: { parse: (e: unknown) => unknown }, action: ActionName): T {
  let parsed: { ok: boolean; data?: T; error?: ApiErrorWire } | undefined;
  try {
    parsed = envelopeSchema.parse(envelope) as { ok: boolean; data?: T; error?: ApiErrorWire };
  } catch {
    throw new FinanceApiError('invalid_response', `The ${action} response did not match the expected contract.`);
  }
  if (!parsed.ok) {
    throw new FinanceApiError(mapServerCode(parsed.error?.code), parsed.error?.message ?? `The ${action} request failed.`);
  }
  return parsed.data as T;
}

/** Server error codes (Code.gs apiError_ / gateway) → client FinanceApiError codes. */
function mapServerCode(code: string | undefined): FinanceApiErrorCode {
  switch (code) {
    case 'unauthorized':
    case 'auth_required':
    case 'auth_not_configured':
      return 'unauthorized';
    case 'sheet_mismatch':
      return 'sheet_mismatch';
    case 'server_not_configured':
    case 'config_missing':
      return 'config_missing';
    case 'timeout':
      return 'timeout';
    case 'sheet_unavailable':
      return 'network';
    case 'writes_disabled':
      return 'writes_disabled';
    case 'invalid_request':
    case 'invalid_action':
      return 'invalid_response';
    default:
      return 'unknown';
  }
}

export type FinanceApi = ReturnType<typeof createFinanceApi>;

export function createFinanceApi(transport: Transport) {
  const call = <T>(action: ActionName, key: keyof typeof Envelopes, params?: Record<string, string | number>) =>
    transport.request(action, params).then((envelope) => unwrap<T>(envelope, Envelopes[key] as never, action));

  return {
    dashboard: {
      get: (): Promise<DashboardPayload> => call('getDashboard', 'dashboard'),
    },
    transactions: {
      list: (query: TransactionsQuery = {}): Promise<TransactionPage> => {
        const params: Record<string, string | number> = {
          page: query.page ?? 1,
          pageSize: query.pageSize ?? 50,
        };
        if (query.search) params.search = query.search;
        if (query.month) params.month = query.month;
        if (query.account) params.account = query.account;
        if (query.category) params.category = query.category;
        if (query.type) params.type = query.type;
        return call('getTransactions', 'transactions', params);
      },
    },
    accounts: {
      list: (): Promise<Account[]> =>
        call<{ items: Account[] }>('getAccounts', 'accounts').then((r) => r.items),
    },
    pending: {
      list: (): Promise<PendingPayment[]> =>
        call<{ items: PendingPayment[] }>('getPendingPayments', 'pending').then((r) => r.items),
    },
    debts: {
      list: (): Promise<Debt[]> => call<{ items: Debt[] }>('getDebts', 'debts').then((r) => r.items),
    },
    budget: {
      get: (): Promise<Budget> => call('getBudget', 'budget'),
    },
    carGoal: {
      get: (): Promise<CarGoal> => call('getCarGoal', 'carGoal'),
    },
    analytics: {
      get: (): Promise<AnalyticsSummary> => call('getAnalyticsSummary', 'analytics'),
    },
  };
}
