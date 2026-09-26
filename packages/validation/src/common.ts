import { z } from 'zod';

/** Shared primitives for every wire contract in the system. */

export const CurrencySchema = z.enum(['EUR', 'USD']);

export const TransactionTypeSchema = z.enum([
  'income',
  'expense',
  'transfer',
  'refund',
  'pending',
  'reconciliation',
  'currencyExchange',
  'cardHold',
]);

/** Types a client may create. The remaining types are Sheet-internal. */
export const CreatableTransactionTypeSchema = z.enum(['income', 'expense', 'transfer', 'refund', 'currencyExchange']);

export const RecordStatusSchema = z.enum(['active', 'void', 'cancelled', 'archived']);

export const ScopeSchema = z.enum(['personal', 'business', 'mixed']);

export const WriteSourceSchema = z.enum(['web', 'mobile', 'mcp', 'recurring', 'import']);

export const InvoiceStatusSchema = z.enum([
  'draft',
  'sent',
  'viewed',
  'partially_paid',
  'paid',
  'overdue',
  'cancelled',
]);

export const RecurrenceFrequencySchema = z.enum(['weekly', 'monthly', 'quarterly', 'yearly']);

export const PendingStatusSchema = z.enum(['open', 'paid', 'cancelled']);

export const DebtStatusSchema = z.enum(['active', 'closed', 'cancelled']);

/** `YYYY-MM-DD`, calendar-validated. */
export const IsoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected a YYYY-MM-DD date.')
  .refine((value) => {
    const [y, m, d] = value.split('-').map(Number);
    if (m < 1 || m > 12 || d < 1) return false;
    return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
  }, 'Not a real calendar date.');

/** `YYYY-MM`. */
export const MonthSchema = z.string().regex(/^\d{4}-\d{2}$/, 'Expected a YYYY-MM month.');

/** Integer cents. Finite, integral, and inside a sane money range. */
export const CentsSchema = z.number().int().finite().min(-100_000_000_000).max(100_000_000_000);

/** Non-negative integer cents (amounts, limits, balances). */
export const NonNegativeCentsSchema = CentsSchema.refine((v) => v >= 0, 'Amount cannot be negative.');

/** Strictly positive integer cents. Any monetary amount a user creates. */
export const PositiveCentsSchema = CentsSchema.refine((v) => v > 0, 'Amount must be greater than zero.');

export const IsoTimestampSchema = z.string().min(1).max(40);

/** Free text, length-bounded, newline-tolerant. Never trimmed to empty here. */
export const TextSchema = z.string().max(500);
/** Short single-line labels (accounts, categories, names). */
export const LabelSchema = z.string().min(1).max(120);
export const LongTextSchema = z.string().max(4000);

export const AttachmentRefSchema = z.object({
  fileId: z.string().min(1).max(300),
  fileName: z.string().min(1).max(260),
  mimeType: z.string().min(1).max(120),
  size: z.number().int().min(0).max(25 * 1024 * 1024),
  createdAt: IsoTimestampSchema,
});

/** Idempotency keys are client-generated, opaque and bounded. */
export const IdempotencyKeySchema = z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/, 'Invalid idempotency key.');

export const SyncVersionSchema = z.number().int().min(0).max(1_000_000_000);

/** Pagination. Page-based to match the existing gateway read contract. */
export const PaginationSchema = z.object({
  page: z.number().int().min(1).max(100_000).default(1),
  pageSize: z.number().int().min(1).max(200).default(50),
});
