/**
 * Read-model types for the mobile screens.
 *
 * Every type here is **derived from the shared client**, never hand-written. A
 * guessed envelope is how a screen ends up reading `data.horizon` on a shape
 * that has `horizons[]`, which type-checks locally and then renders `undefined`
 * on a device. Deriving from the client makes a contract change a compile error
 * here, in this repo, immediately.
 */
import type { finance } from './finance';

/** The client's own surface, so each read is described by its real return type. */
type Api = typeof finance;

export type Overview = Awaited<ReturnType<Api['overview']['get']>>;
export type Analytics = Awaited<ReturnType<Api['analytics']['get']>>;
export type Forecast = Awaited<ReturnType<Api['forecast']['get']>>;
export type Dashboard = Awaited<ReturnType<Api['dashboard']['get']>>;
export type Settings = Awaited<ReturnType<Api['settings']['get']>>;
export type Health = Awaited<ReturnType<Api['health']['get']>>;
export type SearchResults = Awaited<ReturnType<Api['search']['query']>>;
export type AuditPage = Awaited<ReturnType<Api['audit']['list']>>;
export type TransactionPage = Awaited<ReturnType<Api['transactions']['list']>>;
export type InvoicePage = Awaited<ReturnType<Api['invoices']['list']>>;

export type Transaction = TransactionPage['items'][number];
export type Invoice = InvoicePage['items'][number];
export type PendingPayment = Awaited<ReturnType<Api['pending']['list']>>[number];
export type Debt = Awaited<ReturnType<Api['debts']['list']>>[number];
export type Account = Awaited<ReturnType<Api['accounts']['list']>>[number];
export type Client = Awaited<ReturnType<Api['clients']['list']>>[number];
export type RecurringRule = Awaited<ReturnType<Api['recurring']['list']>>[number];
export type Budget = Awaited<ReturnType<Api['budget']['get']>>;
export type CarGoal = Awaited<ReturnType<Api['carGoal']['get']>>;
