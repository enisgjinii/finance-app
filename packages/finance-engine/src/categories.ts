import type { Scope, TransactionType } from './types.ts';

/**
 * Canonical category + scope configuration. Components must import from here
 * rather than hardcoding category strings, so the vocabulary lives in exactly
 * one place and is shared by web, mobile and MCP.
 */

export type CategoryDefinition = {
  name: string;
  scope: Scope;
  type: TransactionType;
  /** i18n key suffix resolved by the UI; MCP returns the raw name. */
  labelKey: string;
};

export const INCOME_CATEGORIES: CategoryDefinition[] = [
  { name: 'Salary', scope: 'business', type: 'income', labelKey: 'category.salary' },
  { name: 'Freelance / Client', scope: 'business', type: 'income', labelKey: 'category.freelance' },
  { name: 'Contracting', scope: 'business', type: 'income', labelKey: 'category.contracting' },
  { name: 'Refund received', scope: 'personal', type: 'refund', labelKey: 'category.refundReceived' },
  { name: 'Other income', scope: 'personal', type: 'income', labelKey: 'category.otherIncome' },
];

export const EXPENSE_CATEGORIES: CategoryDefinition[] = [
  { name: 'Food & Restaurants', scope: 'personal', type: 'expense', labelKey: 'category.food' },
  { name: 'Fuel', scope: 'personal', type: 'expense', labelKey: 'category.fuel' },
  { name: 'Car', scope: 'personal', type: 'expense', labelKey: 'category.car' },
  { name: 'Shopping', scope: 'personal', type: 'expense', labelKey: 'category.shopping' },
  { name: 'Subscriptions', scope: 'personal', type: 'expense', labelKey: 'category.subscriptions' },
  { name: 'Software', scope: 'business', type: 'expense', labelKey: 'category.software' },
  { name: 'University', scope: 'personal', type: 'expense', labelKey: 'category.university' },
  { name: 'Travel', scope: 'mixed', type: 'expense', labelKey: 'category.travel' },
  { name: 'Business expense', scope: 'business', type: 'expense', labelKey: 'category.businessExpense' },
  { name: 'Taxes', scope: 'business', type: 'expense', labelKey: 'category.taxes' },
  { name: 'Accountant', scope: 'business', type: 'expense', labelKey: 'category.accountant' },
  { name: 'Other', scope: 'personal', type: 'expense', labelKey: 'category.other' },
];

export const ALL_CATEGORIES: CategoryDefinition[] = [...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES];

const BY_NAME = new Map(ALL_CATEGORIES.map((c) => [c.name.toLowerCase(), c]));

export const findCategory = (name: string): CategoryDefinition | undefined => BY_NAME.get(String(name ?? '').trim().toLowerCase());

export const categoriesForType = (type: TransactionType): CategoryDefinition[] =>
  type === 'income' || type === 'refund' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

/** Reject a category that cannot belong to the chosen transaction type. */
export const isCategoryValidForType = (name: string, type: TransactionType): boolean => {
  const known = findCategory(name);
  if (!known) return true; // custom categories are allowed; the Sheet has free-text categories
  if (type === 'income') return known.type === 'income';
  if (type === 'refund') return known.type === 'refund';
  if (type === 'expense') return known.type === 'expense';
  return true; // transfer / exchange rows are not categorised
};

export const TRANSACTION_TYPES: { value: TransactionType; labelKey: string }[] = [
  { value: 'expense', labelKey: 'type.expense' },
  { value: 'income', labelKey: 'type.income' },
  { value: 'transfer', labelKey: 'type.transfer' },
  { value: 'refund', labelKey: 'type.refund' },
  { value: 'currencyExchange', labelKey: 'type.currencyExchange' },
];

/** Types a user may create through the app. The others are Sheet-internal. */
export const CREATABLE_TRANSACTION_TYPES: TransactionType[] = [
  'income',
  'expense',
  'transfer',
  'refund',
  'currencyExchange',
];

/** Types that must never count as income or spending. */
export const NON_CASHFLOW_TRANSACTION_TYPES: TransactionType[] = [
  'transfer',
  'currencyExchange',
  'cardHold',
  'reconciliation',
  'pending',
];
