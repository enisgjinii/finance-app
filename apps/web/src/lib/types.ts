/**
 * Web-local view types. They are aliases of the engine's domain types so the
 * UI can never drift from the wire contract.
 */
export type {
  Account,
  AppSettings,
  AttachmentRef,
  Budget,
  BudgetCategory,
  CarGoal,
  Client,
  Debt,
  DebtPayment,
  Invoice,
  InvoiceLineItem,
  InvoicePayment,
  InvoiceStatus,
  PendingPayment,
  RecordStatus,
  RecurringRule,
  Transaction,
  TransactionPage,
  TransactionType,
  Scope,
  WriteSource,
} from '@finance/engine';

export type { AnalyticsSummaryLike } from './analytics-types';

/** Paged invoice read, straight off the wire contract. */
export type { InvoicePageWire as InvoicePage } from '@finance/validation';
