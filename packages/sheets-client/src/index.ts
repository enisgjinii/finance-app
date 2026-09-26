export { createFinanceApi, type FinanceApi, type TransactionsQuery, type InvoicesQuery, type AuditQuery } from './finance-api.ts';
export { createGatewayTransport, WRITE_PATHS, type TransportConfig } from './transports/http.ts';
export { createMockTransport, type MockStore } from './transports/mock.ts';
export { FinanceApiError, isFinanceApiError, type FinanceApiErrorCode } from './errors.ts';
export type { Transport, Validator } from './transport.ts';
export {
  MOCK_AS_OF,
  MOCK_MONTH,
  mockTransactions,
  mockAccounts,
  mockPending,
  mockDebts,
  mockClients,
  mockInvoices,
  mockRecurring,
  mockBudget,
  mockCarGoal,
  mockSettings,
} from './mock-fixtures.ts';
