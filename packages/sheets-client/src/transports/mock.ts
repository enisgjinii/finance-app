import {
  calculateAvailableMoney,
  calculateMonthlyIncome,
  calculateMonthlySpending,
  calculateNetCashflow,
  calculatePendingByCurrency,
  calculateDebtTotal,
  calculateGoalProgress,
  calculateTotalBalance,
  toCents,
} from '@finance/engine';
import type { Transport } from '../finance-api.ts';
import { mockAccounts, mockDebts, mockPending, mockTransactions, readLocalAdditions, writeLocalAddition } from '../mock-fixtures.ts';

/** Deterministic in-memory backend used ONLY when VITE_DATA_SOURCE=mock. */
const delay = (ms = 150) => new Promise((r) => setTimeout(r, ms));

const envelope = (data: unknown) => ({ ok: true as const, data });

const CURRENT_MONTH = '2026-09';

export function createMockTransport(): Transport {
  return {
    async request(action, params = {}) {
      await delay();
      const all = [...readLocalAdditions(), ...mockTransactions].sort((a, b) => b.date.localeCompare(a.date));

      switch (action) {
        case 'getDashboard': {
          const totalBalance = calculateTotalBalance(mockAccounts);
          const pendingByCurrency = calculatePendingByCurrency(mockPending);
          const carFund = { currentCents: 109420, targetCents: 2500000, minimumMonthlyCents: 81600 };
          return envelope({
            asOf: '2026-09-25',
            month: CURRENT_MONTH,
            totalBalance,
            monthlyIncome: { EUR: calculateMonthlyIncome(all, CURRENT_MONTH, 'EUR') },
            monthlySpending: { EUR: calculateMonthlySpending(all, CURRENT_MONTH, 'EUR') },
            previousMonthSpending: { EUR: calculateMonthlySpending(all, '2026-08', 'EUR') },
            netCashflow: calculateNetCashflow(all, CURRENT_MONTH),
            availableMoneyCents: calculateAvailableMoney(totalBalance, 100000),
            pendingByCurrency,
            pendingClientCount: mockPending.filter((p) => p.status === 'open').length,
            debtTotalCents: calculateDebtTotal(mockDebts),
            debtActiveCount: mockDebts.length,
            carFund,
            recentTransactions: all.slice(0, 5),
            analytics: {
              incomeYtdCents: toCents(14569.44),
              freelanceContractingYtdCents: toCents(14069.44),
              averageSixMonthIncomeCents: toCents(1740.98),
              businessIncomeMonthEurCents: toCents(750),
              monthLabel: 'September 2026',
            },
          });
        }
        case 'getTransactions': {
          const page = Number(params.page ?? 1);
          const pageSize = Number(params.pageSize ?? 50);
          const search = String(params.search ?? '').toLowerCase();
          let rows = all;
          if (params.month) rows = rows.filter((t) => t.date.startsWith(String(params.month)));
          if (params.account) rows = rows.filter((t) => t.account === params.account);
          if (params.category) rows = rows.filter((t) => t.category === params.category);
          if (params.type) rows = rows.filter((t) => t.type === params.type);
          if (search) rows = rows.filter((t) => `${t.description} ${t.account} ${t.category}`.toLowerCase().includes(search));
          return envelope({
            items: rows.slice((page - 1) * pageSize, page * pageSize),
            total: rows.length,
            page,
            pageSize,
            facets: {
              accounts: [...new Set(all.map((t) => t.account))].sort(),
              categories: [...new Set(all.map((t) => t.category))].sort(),
              types: [...new Set(all.map((t) => t.type))],
              months: [...new Set(all.map((t) => t.date.slice(0, 7)))].sort().reverse(),
            },
          });
        }
        case 'getAccounts':
          return envelope({ items: mockAccounts });
        case 'getPendingPayments':
          return envelope({ items: mockPending });
        case 'getDebts':
          return envelope({ items: mockDebts });
        case 'getBudget':
          return envelope({
            month: CURRENT_MONTH,
            protectedReserveCents: 100000,
            categories: [
              { name: 'Food & Restaurants', limitCents: 18000, spentCents: 21689 },
              { name: 'Clothing & Shopping', limitCents: 4000, spentCents: 11758 },
              { name: 'Digital & Subscriptions', limitCents: 2500, spentCents: 1776 },
            ],
          });
        case 'getCarGoal': {
          const goal = { currentCents: 109420, targetCents: 2500000, minimumMonthlyCents: 81600 };
          return envelope({ ...goal, ...calculateGoalProgress(goal.currentCents, goal.targetCents) });
        }
        case 'getAnalyticsSummary':
          return envelope({
            incomeYtdCents: toCents(14569.44),
            freelanceContractingYtdCents: toCents(14069.44),
            averageSixMonthIncomeCents: toCents(1740.98),
            businessIncomeMonthEurCents: toCents(750),
            monthLabel: 'September 2026',
          });
        default:
          return { ok: false, error: { code: 'unknown', message: `Unsupported mock action: ${String(action)}` } };
      }
    },
  };
}

/** Quick-add used by the dashboard modal in mock mode only (localStorage, never the Sheet). */
export { writeLocalAddition };
