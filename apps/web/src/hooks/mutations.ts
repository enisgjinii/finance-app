import { useCallback, useRef } from 'react';
import { useMutation, useQueryClient, type UseMutationResult } from '@tanstack/react-query';
import { getFinanceApi } from '../services/financeApi';
import { useToast } from './useToast';
import { describeError } from '../lib/describeError';
import { useI18n } from '../i18n';
import { newIdempotencyKey } from '../lib/writeGuards';
import {
  afterBudgetWrite,
  afterDebtWrite,
  afterInvoiceWrite,
  afterReceivableWrite,
  afterSettingsWrite,
  afterTransactionWrite,
} from '../lib/queryKeys';
import { DEBT_CURRENCY, formatCents } from '@finance/engine';
import type { DescribedError } from '../lib/describeError';
import type { AppSettings, Budget, CarGoal, Client, Debt, Invoice, PendingPayment, Transaction } from '../lib/types';
import type { TransactionType } from '@finance/engine';

/**
 * One hook per mutation.
 *
 * Rules applied to every one of them:
 *  • `retry: false` — a financial write is NEVER auto-retried. A retry without
 *    an idempotency key would create a second record.
 *  • A failure surfaces the stable error code through a toast, with a specific
 *    message for every code.
 *  • Success invalidates exactly the affected reads.
 */

/** Engine amounts are decimal; the ledger stores integer cents. Convert once, here. */
const centsOf = (entity: { amount: number; amountCents?: number }): number =>
  entity.amountCents ?? Math.round(entity.amount * 100);

const prefixes = (queryClient: ReturnType<typeof useQueryClient>, keys: readonly string[]) => {
  for (const key of keys) void queryClient.invalidateQueries({ queryKey: [key] });
};

type MutationConfig<TVars, TEntity> = {
  /** Reads to drop after a successful write. */
  invalidates: readonly string[];
  mutationFn: (vars: TVars) => Promise<TEntity>;
  successMessage: (entity: TEntity, vars: TVars) => string;
};

function useFinanceMutation<TVars, TEntity>(config: MutationConfig<TVars, TEntity>): UseMutationResult<TEntity, DescribedError, TVars> {
  const queryClient = useQueryClient();
  const { notify } = useToast();
  const { t } = useI18n();

  return useMutation<TEntity, DescribedError, TVars>({
    // Never auto-retry a financial write.
    retry: false,
    mutationFn: config.mutationFn,
    onSuccess: (entity, vars) => {
      prefixes(queryClient, config.invalidates);
      notify(config.successMessage(entity, vars));
    },
    onError: (error) => {
      const described = describeError(error);
      const detail = described.rawDetail ? ` — ${described.rawDetail}` : '';
      notify(`${t(described.titleKey)}${detail}`);
    },
  });
}

/* ─────────────────────────── transactions ─────────────────────────── */

/** Both are part of every write contract; optional on the wire, never optional for a UI intent. */
export type WriteGuards = {
  /** One key per user intent. Reused on a manual retry of the same submission. */
  idempotencyKey?: string;
  /** Optimistic concurrency: the row version the user actually saw. */
  expectedSyncVersion?: number;
};

export type CreateTransactionVars = WriteGuards & {
  type: TransactionType;
  amountCents: number;
  currency: 'EUR' | 'USD';
  date: string;
  description: string;
  account: string;
  category: string;
  scope: 'personal' | 'business' | 'mixed';
  note?: string;
  client?: string;
  project?: string;
  destinationAccount?: string;
  destinationAmountCents?: number;
  destinationCurrency?: 'EUR' | 'USD';
  appliedRate?: number;
};

export type UpdateTransactionVars = WriteGuards & Partial<Omit<CreateTransactionVars, keyof WriteGuards>> & { id: string };

export const useCreateTransaction = () => {
  const { t } = useI18n();
  return useFinanceMutation<CreateTransactionVars, Transaction>({
    invalidates: afterTransactionWrite,
    mutationFn: (vars) => getFinanceApi().transactions.create(vars),
    successMessage: (entity) => t('toast.txCreated', { amount: formatCents(centsOf(entity), entity.currency), description: entity.description }),
  });
};

export const useUpdateTransaction = () => {
  const { t } = useI18n();
  return useFinanceMutation<UpdateTransactionVars, Transaction>({
    invalidates: afterTransactionWrite,
    mutationFn: (vars) => getFinanceApi().transactions.update(vars.id, vars),
    successMessage: () => t('toast.txUpdated'),
  });
};

export const useVoidTransaction = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; reason?: string }, Transaction>({
    invalidates: afterTransactionWrite,
    mutationFn: (vars) => getFinanceApi().transactions.void(vars.id, vars),
    successMessage: () => t('toast.txVoided'),
  });
};

export const useDuplicateTransaction = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { source: Transaction }, Transaction>({
    invalidates: afterTransactionWrite,
    mutationFn: ({ source, idempotencyKey }) =>
      getFinanceApi().transactions.create({
        type: source.type,
        amountCents: Math.round(source.amount * 100),
        currency: source.currency,
        date: new Date().toISOString().slice(0, 10),
        description: source.description,
        account: source.account,
        category: source.category,
        scope: source.scope,
        note: source.note,
        client: source.client,
        project: source.project,
        destinationAccount: source.destinationAccount,
        destinationAmountCents: source.destinationAmount === undefined ? undefined : Math.round(source.destinationAmount * 100),
        destinationCurrency: source.destinationCurrency,
        appliedRate: source.appliedRate,
        idempotencyKey,
      }),
    successMessage: () => t('toast.txDuplicated'),
  });
};

/**
 * Attach a receipt.
 *
 * Only the Drive id is sent: the server resolves name, MIME type and size from
 * Drive, so the browser never claims what a file is. The local type/MIME/size
 * rules below exist to fail fast in the form, not to authorise the write.
 */
export type AttachmentVars = WriteGuards & { id: string; fileId: string };

/** Allowed upload types, matching the server's `libValidateAttachment_`. */
export const ALLOWED_RECEIPT_TYPES: { mime: string; extensions: string[] }[] = [
  { mime: 'application/pdf', extensions: ['.pdf'] },
  { mime: 'image/jpeg', extensions: ['.jpg', '.jpeg'] },
  { mime: 'image/png', extensions: ['.png'] },
  { mime: 'image/webp', extensions: ['.webp'] },
];
export const MAX_RECEIPT_BYTES = 25 * 1024 * 1024;

/**
 * Local pre-check for a file the user is about to reference. Drive is still the
 * authority: this only avoids a pointless round trip for an obvious mistake.
 */
export const validateReceipt = (file: { name: string; type: string; size: number }): string | null => {
  const mime = file.type.toLowerCase();
  const rule = ALLOWED_RECEIPT_TYPES.find((entry) => entry.mime === mime);
  if (!rule) return 'unsupported';
  const lower = file.name.toLowerCase();
  if (!rule.extensions.some((extension) => lower.endsWith(extension))) return 'unsupported';
  if (file.size <= 0) return 'empty';
  if (file.size > MAX_RECEIPT_BYTES) return 'tooLarge';
  return null;
};

export const useAttachReceipt = () => {
  const { t } = useI18n();
  return useFinanceMutation<AttachmentVars, Transaction>({
    invalidates: afterTransactionWrite,
    mutationFn: (vars) =>
      getFinanceApi().transactions.attachReceipt(vars.id, {
        fileId: vars.fileId,
        expectedSyncVersion: vars.expectedSyncVersion,
        idempotencyKey: vars.idempotencyKey,
      }),
    successMessage: () => t('toast.receiptAttached'),
  });
};

export const useDetachReceipt = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string }, Transaction>({
    invalidates: afterTransactionWrite,
    mutationFn: (vars) => getFinanceApi().transactions.detachReceipt(vars.id, vars),
    successMessage: () => t('toast.receiptDetached'),
  });
};

/* ─────────────────────────── pending payments ─────────────────────────── */

export type CreatePendingVars = WriteGuards & {
  client: string;
  amountCents: number;
  currency: 'EUR' | 'USD';
  addedAt: string;
  dueDate?: string;
  note?: string;
  priority?: string;
  account?: string;
  clientId?: string;
  project?: string;
};

export const useCreatePendingPayment = () => {
  const { t } = useI18n();
  return useFinanceMutation<CreatePendingVars, PendingPayment>({
    invalidates: afterReceivableWrite,
    mutationFn: (vars) => getFinanceApi().pending.create(vars),
    successMessage: (entity) => t('toast.pendingCreated', { client: entity.client }),
  });
};

export const useUpdatePendingPayment = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string } & Partial<Omit<CreatePendingVars, keyof WriteGuards>>, PendingPayment>({
    invalidates: afterReceivableWrite,
    mutationFn: (vars) => getFinanceApi().pending.update(vars.id, vars),
    successMessage: () => t('toast.pendingUpdated'),
  });
};

export const useMarkPendingPaid = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; paidOn?: string; createTransaction: boolean; account?: string }, { entity: PendingPayment; transaction: Transaction | null }>({
    invalidates: afterReceivableWrite,
    mutationFn: (vars) => getFinanceApi().pending.markPaid(vars.id, vars),
    successMessage: (result) => (result.transaction ? t('toast.pendingPaidWithTx') : t('toast.pendingPaid')),
  });
};

export const useCancelPendingPayment = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; reason?: string }, PendingPayment>({
    invalidates: afterReceivableWrite,
    mutationFn: (vars) => getFinanceApi().pending.cancel(vars.id, vars),
    successMessage: () => t('toast.pendingCancelled'),
  });
};

/* ─────────────────────────── debts ─────────────────────────── */

export const useCreateDebt = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { creditor: string; originalAmountCents: number; type?: string; interestRate?: number; minimumPaymentCents?: number; dueDate?: string; note?: string }, Debt>({
    invalidates: afterDebtWrite,
    mutationFn: (vars) => getFinanceApi().debts.create(vars),
    successMessage: (entity) => t('toast.debtCreated', { creditor: entity.creditor }),
  });
};

export const useUpdateDebt = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; creditor?: string; minimumPaymentCents?: number; dueDate?: string; note?: string }, Debt>({
    invalidates: afterDebtWrite,
    mutationFn: (vars) => getFinanceApi().debts.update(vars.id, vars),
    successMessage: () => t('toast.debtUpdated'),
  });
};

export const useRecordDebtPayment = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; amountCents: number; paidOn?: string; note?: string; createTransaction: boolean }, { entity: Debt; transaction: Transaction | null }>({
    invalidates: afterDebtWrite,
    mutationFn: (vars) => getFinanceApi().debts.recordPayment(vars.id, vars),
    successMessage: (result) => t('toast.debtPaymentRecorded', { remaining: formatCents(result.entity.remainingAmountCents, DEBT_CURRENCY) }),
  });
};

export const useCloseDebt = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string }, Debt>({
    invalidates: afterDebtWrite,
    mutationFn: (vars) => getFinanceApi().debts.close(vars.id, vars),
    successMessage: () => t('toast.debtClosed'),
  });
};

/* ─────────────────────────── budget + car goal ─────────────────────────── */

export const useUpdateBudget = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { categoryLimits?: Record<string, number>; protectedReserveCents?: number }, Budget>({
    invalidates: afterBudgetWrite,
    mutationFn: (vars) => getFinanceApi().budget.update(vars),
    successMessage: () => t('toast.budgetUpdated'),
  });
};

export const useUpdateCarGoal = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { targetCents?: number; minimumMonthlyCents?: number }, CarGoal>({
    invalidates: afterBudgetWrite,
    mutationFn: (vars) => getFinanceApi().carGoal.update(vars),
    successMessage: () => t('toast.carGoalUpdated'),
  });
};

/* ─────────────────────────── clients ─────────────────────────── */

export const useCreateClient = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { name: string; company?: string; email?: string; phone?: string; country?: string; defaultCurrency?: 'EUR' | 'USD' }, Client>({
    invalidates: ['clients', 'search'] as const,
    mutationFn: (vars) => getFinanceApi().clients.create(vars),
    successMessage: (entity) => t('toast.clientCreated', { name: entity.name }),
  });
};

export const useUpdateClient = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; name?: string; company?: string; email?: string; phone?: string; country?: string; defaultCurrency?: 'EUR' | 'USD' }, Client>({
    invalidates: ['clients', 'invoices', 'search'] as const,
    mutationFn: (vars) => getFinanceApi().clients.update(vars.id, vars),
    successMessage: () => t('toast.clientUpdated'),
  });
};

/* ─────────────────────────── invoices ─────────────────────────── */

export type InvoiceLineInput = { description: string; quantityMilli: number; unitPriceCents: number; taxRateBasisPoints: number };

export const useCreateInvoice = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & Record<string, unknown>, Invoice>({
    invalidates: afterInvoiceWrite,
    mutationFn: (vars) => getFinanceApi().invoices.create(vars),
    successMessage: (entity) => t('toast.invoiceCreated', { number: entity.invoiceNumber }),
  });
};

export const useUpdateInvoice = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string } & Record<string, unknown>, Invoice>({
    invalidates: afterInvoiceWrite,
    mutationFn: (vars) => getFinanceApi().invoices.update(vars.id, vars),
    successMessage: () => t('toast.invoiceUpdated'),
  });
};

export const useRecordInvoicePayment = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; amountCents: number; paidOn?: string; method?: string; createTransaction: boolean }, { entity: Invoice; transaction: Transaction | null }>({
    invalidates: afterInvoiceWrite,
    mutationFn: (vars) => getFinanceApi().invoices.recordPayment(vars.id, vars),
    successMessage: (result) => t('toast.invoicePaymentRecorded', { status: result.entity.status }),
  });
};

export const useCancelInvoice = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string; reason?: string }, Invoice>({
    invalidates: afterInvoiceWrite,
    mutationFn: (vars) => getFinanceApi().invoices.cancel(vars.id, vars),
    successMessage: () => t('toast.invoiceCancelled'),
  });
};

export const useDuplicateInvoice = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & { id: string }, Invoice>({
    invalidates: afterInvoiceWrite,
    mutationFn: (vars) => getFinanceApi().invoices.duplicate(vars.id, vars),
    successMessage: (entity) => t('toast.invoiceDuplicated', { number: entity.invoiceNumber }),
  });
};

/* ─────────────────────────── settings ─────────────────────────── */

export const useUpdateSettings = () => {
  const { t } = useI18n();
  return useFinanceMutation<WriteGuards & Record<string, unknown>, AppSettings>({
    invalidates: afterSettingsWrite,
    mutationFn: (vars) => getFinanceApi().settings.update(vars),
    successMessage: () => t('toast.settingsSaved'),
  });
};

/**
 * Mint an idempotency key for ONE user intent.
 *
 * A financial write is never auto-retried, so a double-click or a manual retry
 * of the same submission must reuse one key — otherwise it writes a second
 * record. Components mint a key when the form opens and hold it for that form's
 * lifetime; a new intent means a new key.
 */
export { newIdempotencyKey };
