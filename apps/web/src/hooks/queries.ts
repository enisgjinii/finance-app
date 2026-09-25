import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { TransactionsQuery } from '@finance/sheets-client';
import { getFinanceApi } from '../services/financeApi';
import { CACHE } from '../lib/queryClient';

export const useDashboard = () =>
  useQuery({
    queryKey: ['dashboard'],
    queryFn: () => getFinanceApi().dashboard.get(),
    staleTime: CACHE.dashboard,
  });

/** Pagination-aware key: every page/filter combination caches independently. */
export const useTransactions = (query: TransactionsQuery) =>
  useQuery({
    queryKey: ['transactions', query],
    queryFn: () => getFinanceApi().transactions.list(query),
    staleTime: CACHE.transactions,
    // Pages/filters swap instantly from cache instead of flashing a spinner.
    placeholderData: keepPreviousData,
  });

export const useAccounts = () =>
  useQuery({
    queryKey: ['accounts'],
    queryFn: () => getFinanceApi().accounts.list(),
    staleTime: CACHE.lists,
  });

export const usePending = () =>
  useQuery({
    queryKey: ['pending'],
    queryFn: () => getFinanceApi().pending.list(),
    staleTime: CACHE.lists,
  });

export const useDebts = () =>
  useQuery({
    queryKey: ['debts'],
    queryFn: () => getFinanceApi().debts.list(),
    staleTime: CACHE.lists,
  });

export const useBudget = () =>
  useQuery({
    queryKey: ['budget'],
    queryFn: () => getFinanceApi().budget.get(),
    staleTime: CACHE.lists,
  });

export const useCarGoal = () =>
  useQuery({
    queryKey: ['carGoal'],
    queryFn: () => getFinanceApi().carGoal.get(),
    staleTime: CACHE.lists,
  });
