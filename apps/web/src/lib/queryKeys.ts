import type { InvoicesQuery, TransactionsQuery } from '@finance/sheets-client';

/**
 * One factory for every query key. Mutations and queries import from here, so a
 * cache invalidation can never drift from the key that populated the cache.
 */
export const qk = {
  dashboard: ['dashboard'] as const,
  overview: ['overview'] as const,
  accounts: ['accounts'] as const,
  pending: ['pending'] as const,
  debts: ['debts'] as const,
  budget: ['budget'] as const,
  carGoal: ['carGoal'] as const,
  settings: ['settings'] as const,
  recurring: ['recurring'] as const,
  audit: (query: Record<string, unknown> = {}) => ['audit', query] as const,
  transactions: (query: TransactionsQuery = {}) => ['transactions', query] as const,
  transaction: (id: string) => ['transaction', id] as const,
  invoices: (query: InvoicesQuery = {}) => ['invoices', query] as const,
  /** Single-invoice read, kept distinct from the list so a filter change cannot overwrite it. */
  invoice: (id: string) => ['invoice', id] as const,
  clients: ['clients'] as const,
  analytics: (currency: string) => ['analytics', currency] as const,
  forecast: (currency: string) => ['forecast', currency] as const,
  search: (query: string) => ['search', query] as const,
  health: ['health'] as const,
  authSession: ['auth-session'] as const,
  /** Owner-safe MCP integration metadata. Not affected by finance writes. */
  mcpStatus: ['integrations', 'mcp', 'status'] as const,
};

/**
 * After a successful write, drop the reads that write key affects. Mirrors
 * `WRITE_INVALIDATES` in @finance/validation, expressed as query-key prefixes.
 */
export const INVALIDATION_PREFIXES = [
  'dashboard',
  'overview',
  'transactions',
  'transaction',
  'analytics',
  'budget',
  'carGoal',
  'accounts',
  'pending',
  'debts',
  'invoices',
  'clients',
  'recurring',
  'search',
  'forecast',
  'audit',
  'settings',
  'health',
] as const;

/** Precise invalidation for a transaction write. */
export const afterTransactionWrite = ['dashboard', 'overview', 'transactions', 'transaction', 'analytics', 'budget', 'search', 'forecast'] as const;
/** Pending/debt writes also move the receivable and runway figures. */
export const afterReceivableWrite = ['pending', 'dashboard', 'overview', 'analytics', 'forecast', 'search', 'transactions'] as const;
export const afterDebtWrite = ['debts', 'dashboard', 'overview', 'analytics', 'forecast', 'search'] as const;
export const afterBudgetWrite = ['budget', 'dashboard', 'overview', 'analytics', 'carGoal'] as const;
export const afterInvoiceWrite = ['invoice', 'invoices', 'clients', 'dashboard', 'overview', 'analytics', 'forecast', 'search', 'transactions'] as const;
export const afterSettingsWrite = ['settings', 'invoices', 'carGoal'] as const;
