import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import type { AuditQuery, InvoicesQuery, TransactionsQuery } from '@finance/sheets-client';
import type { Account, AnalyticsSummaryLike, CarGoal, Client, Debt, InvoicePage, PendingPayment, RecurringRule, Transaction, TransactionPage } from '../lib/types';
import { getFinanceApi } from '../services/financeApi';
import { qk } from '../lib/queryKeys';
import { CACHE } from '../lib/queryClient';

/** Pagination-aware key: every page/filter combination caches independently. */
export const useDashboard = () =>
  useQuery({ queryKey: qk.dashboard, queryFn: () => getFinanceApi().dashboard.get(), staleTime: CACHE.dashboard });

export const useOverview = () => useQuery({ queryKey: qk.overview, queryFn: () => getFinanceApi().overview.get(), staleTime: 30_000 });

export const useTransactions = (query: TransactionsQuery): UseQueryResult<TransactionPage> =>
  useQuery({
    queryKey: qk.transactions(query),
    queryFn: () => getFinanceApi().transactions.list(query),
    // Pages/filters swap instantly from cache instead of flashing a spinner.
    placeholderData: keepPreviousData,
  });

export const useTransaction = (id: string | null) =>
  useQuery({ queryKey: qk.transaction(id ?? ''), queryFn: () => getFinanceApi().transactions.get(String(id)), enabled: Boolean(id) });

export const useAccounts = (): UseQueryResult<Account[]> => useQuery({ queryKey: qk.accounts, queryFn: () => getFinanceApi().accounts.list() });

export const usePending = (): UseQueryResult<PendingPayment[]> => useQuery({ queryKey: qk.pending, queryFn: () => getFinanceApi().pending.list() });

export const useDebts = (): UseQueryResult<Debt[]> => useQuery({ queryKey: qk.debts, queryFn: () => getFinanceApi().debts.list() });

export const useBudget = () => useQuery({ queryKey: qk.budget, queryFn: () => getFinanceApi().budget.get() });

export const useCarGoal = (): UseQueryResult<CarGoal> => useQuery({ queryKey: qk.carGoal, queryFn: () => getFinanceApi().carGoal.get() });

export const useClients = (): UseQueryResult<Client[]> => useQuery({ queryKey: qk.clients, queryFn: () => getFinanceApi().clients.list() });

export const useInvoices = (query: InvoicesQuery = {}) =>
  useQuery({ queryKey: qk.invoices(query), queryFn: () => getFinanceApi().invoices.list(query), placeholderData: keepPreviousData });

export const useInvoice = (id: string | null) =>
  useQuery({ queryKey: qk.invoice(String(id ?? '')), queryFn: () => getFinanceApi().invoices.get(String(id)), enabled: Boolean(id) });

export const useRecurring = (): UseQueryResult<RecurringRule[]> =>
  useQuery({ queryKey: qk.recurring, queryFn: () => getFinanceApi().recurring.list() });

export const useSettings = () => useQuery({ queryKey: qk.settings, queryFn: () => getFinanceApi().settings.get() });

export const useAnalytics = (currency: 'EUR' | 'USD' = 'EUR') =>
  useQuery({ queryKey: qk.analytics(currency), queryFn: () => getFinanceApi().analytics.get({ currency }), staleTime: 60_000 });

export const useForecast = (currency: 'EUR' | 'USD' = 'EUR') =>
  useQuery({ queryKey: qk.forecast(currency), queryFn: () => getFinanceApi().forecast.get({ currency }), staleTime: 60_000 });

export const useAudit = (query: AuditQuery = {}) =>
  useQuery({
    queryKey: qk.audit(query),
    queryFn: () => getFinanceApi().audit.list(query),
    // The audit log only changes when this app writes, so it can be a little stale.
    staleTime: 15_000,
  });

export const useHealth = () => useQuery({ queryKey: qk.health, queryFn: () => getFinanceApi().health.get(), retry: false, staleTime: 60_000 });

/** Owner-safe MCP integration status. Rarely changes; cached aggressively. */
export const useMcpStatus = () =>
  useQuery({ queryKey: qk.mcpStatus, queryFn: () => getFinanceApi().integrations.mcpStatus(), retry: false, staleTime: 120_000 });

/** Debounced global search. Disabled for an empty query so no request is made. */
export const useSearch = (query: string) =>
  useQuery({
    queryKey: qk.search(query),
    queryFn: () => getFinanceApi().search.query(query, 20),
    enabled: query.trim().length > 1,
    staleTime: 30_000,
  });

export type { Transaction };
