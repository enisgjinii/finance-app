import { z } from 'zod';
import {
  AttachmentRefSchema,
  CreatableTransactionTypeSchema,
  CurrencySchema,
  IdempotencyKeySchema,
  IsoDateSchema,
  LabelSchema,
  LongTextSchema,
  NonNegativeCentsSchema,
  PositiveCentsSchema,
  RecordStatusSchema,
  RecurrenceFrequencySchema,
  ScopeSchema,
  SyncVersionSchema,
  TextSchema,
} from './common.ts';

/**
 * Mutation contracts. Money crosses the wire as INTEGER CENTS — never a float.
 * `idempotencyKey` is optional but strongly recommended: without it a retried
 * request creates a second record, because the gateway deliberately never
 * auto-retries writes on the client's behalf.
 * `expectedSyncVersion` enables optimistic concurrency: a stale value yields
 * `version_conflict` instead of silently overwriting newer data.
 */

const Money = NonNegativeCentsSchema;
/** Any amount a user enters for a new financial event. */
const Amount = PositiveCentsSchema;

const Common = {
  idempotencyKey: IdempotencyKeySchema.optional(),
  expectedSyncVersion: SyncVersionSchema.optional(),
};

/* ───────────────────────────── transactions ───────────────────────────── */

export const CreateTransactionRequestSchema = z
  .object({
    type: CreatableTransactionTypeSchema,
    amountCents: Amount,
    currency: CurrencySchema.default('EUR'),
    date: IsoDateSchema,
    description: LabelSchema,
    account: LabelSchema,
    category: TextSchema.default('Other'),
    scope: ScopeSchema.default('personal'),
    note: TextSchema.optional(),
    client: LabelSchema.optional(),
    project: LabelSchema.optional(),
    /** Required for `transfer`. */
    destinationAccount: LabelSchema.optional(),
    /** Required for `currencyExchange`: amount received. */
    destinationAmountCents: Amount.optional(),
    destinationCurrency: CurrencySchema.optional(),
    /** Explicit, user-supplied rate. Never fetched or invented. */
    appliedRate: z.number().finite().gt(0).max(1_000_000).optional(),
    attachment: AttachmentRefSchema.optional(),
    ...Common,
  })
  .superRefine((value, ctx) => {
    if (value.type === 'transfer') {
      if (!value.destinationAccount) {
        ctx.addIssue({ code: 'custom', path: ['destinationAccount'], message: 'A transfer needs a destination account.' });
      } else if (value.destinationAccount.trim().toLowerCase() === value.account.trim().toLowerCase()) {
        ctx.addIssue({ code: 'custom', path: ['destinationAccount'], message: 'Source and destination accounts must differ.' });
      }
    }
    if (value.type === 'currencyExchange') {
      if (!value.destinationAccount) {
        ctx.addIssue({ code: 'custom', path: ['destinationAccount'], message: 'A currency exchange needs a destination account.' });
      }
      if (value.destinationAmountCents === undefined) {
        ctx.addIssue({ code: 'custom', path: ['destinationAmountCents'], message: 'A currency exchange needs the amount actually received.' });
      }
      if (!value.destinationCurrency) {
        ctx.addIssue({ code: 'custom', path: ['destinationCurrency'], message: 'A currency exchange needs the destination currency.' });
      } else if (value.destinationCurrency === value.currency) {
        ctx.addIssue({ code: 'custom', path: ['destinationCurrency'], message: 'A currency exchange must change currency.' });
      }
      if (value.appliedRate === undefined) {
        ctx.addIssue({ code: 'custom', path: ['appliedRate'], message: 'A currency exchange needs the rate you actually got.' });
      }
    }
    if (value.amountCents <= 0) {
      ctx.addIssue({ code: 'custom', path: ['amountCents'], message: 'Amount must be greater than zero.' });
    }
  });

export const UpdateTransactionRequestSchema = z
  .object({
    amountCents: Amount.optional(),
    date: IsoDateSchema.optional(),
    description: LabelSchema.optional(),
    account: LabelSchema.optional(),
    category: TextSchema.optional(),
    scope: ScopeSchema.optional(),
    note: TextSchema.optional(),
    client: LabelSchema.optional(),
    project: LabelSchema.optional(),
    destinationAccount: LabelSchema.optional(),
    destinationAmountCents: Amount.optional(),
    destinationCurrency: CurrencySchema.optional(),
    appliedRate: z.number().finite().gt(0).max(1_000_000).optional(),
    attachment: AttachmentRefSchema.optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'An update must change at least one field.' });

export const VoidTransactionRequestSchema = z.object({
  reason: TextSchema.optional(),
  ...Common,
});

/* ───────────────────────────── pending payments ───────────────────────────── */

export const CreatePendingPaymentRequestSchema = z.object({
  client: LabelSchema,
  amountCents: Amount,
  currency: CurrencySchema.default('EUR'),
  addedAt: IsoDateSchema,
  dueDate: IsoDateSchema.optional(),
  note: TextSchema.optional(),
  priority: TextSchema.max(40).optional(),
  account: LabelSchema.optional(),
  clientId: z.string().max(64).optional(),
  project: LabelSchema.optional(),
  ...Common,
});

export const UpdatePendingPaymentRequestSchema = z
  .object({
    client: LabelSchema.optional(),
    amountCents: Amount.optional(),
    dueDate: IsoDateSchema.optional(),
    note: TextSchema.optional(),
    priority: TextSchema.max(40).optional(),
    account: LabelSchema.optional(),
    project: LabelSchema.optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'An update must change at least one field.' });

export const MarkPendingPaidRequestSchema = z.object({
  paidOn: IsoDateSchema.optional(),
  amountCents: Amount.optional(),
  /** Create the matching income transaction. Default true. */
  createTransaction: z.boolean().default(true),
  account: LabelSchema.optional(),
  note: TextSchema.optional(),
  ...Common,
});

export const CancelPendingPaymentRequestSchema = z.object({
  reason: TextSchema.optional(),
  ...Common,
});

/* ───────────────────────────── debts ───────────────────────────── */

export const CreateDebtRequestSchema = z.object({
  creditor: LabelSchema,
  type: TextSchema.max(80).default('personal'),
  originalAmountCents: Money,
  interestRate: z.number().finite().min(0).max(1000).default(0),
  minimumPaymentCents: Money.default(0),
  dueDate: IsoDateSchema.optional(),
  priority: TextSchema.max(40).optional(),
  note: TextSchema.optional(),
  ...Common,
});

export const UpdateDebtRequestSchema = z
  .object({
    creditor: LabelSchema.optional(),
    type: TextSchema.max(80).optional(),
    interestRate: z.number().finite().min(0).max(1000).optional(),
    minimumPaymentCents: Money.optional(),
    dueDate: IsoDateSchema.optional(),
    priority: TextSchema.max(40).optional(),
    note: TextSchema.optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'An update must change at least one field.' });

export const RecordDebtPaymentRequestSchema = z.object({
  amountCents: Amount,
  paidOn: IsoDateSchema.optional(),
  note: TextSchema.optional(),
  /** Create a matching expense transaction. Default false. */
  createTransaction: z.boolean().default(false),
  account: LabelSchema.optional(),
  ...Common,
});

export const CloseDebtRequestSchema = z.object({
  note: TextSchema.optional(),
  ...Common,
});

/* ───────────────────────────── budget ───────────────────────────── */

export const UpdateBudgetRequestSchema = z
  .object({
    month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
    protectedReserveCents: Money.optional(),
    /** Category-name → new limit. Names must already exist in the Sheet. */
    categoryLimits: z.record(LabelSchema, Money).optional(),
    ...Common,
  })
  .refine((v) => v.categoryLimits !== undefined || v.protectedReserveCents !== undefined, {
    message: 'Provide categoryLimits, protectedReserveCents, or both.',
  });

export const UpdateCarGoalRequestSchema = z
  .object({
    targetCents: Money.optional(),
    minimumMonthlyCents: Money.optional(),
    ...Common,
  })
  .refine((v) => v.targetCents !== undefined || v.minimumMonthlyCents !== undefined, {
    message: 'Provide targetCents, minimumMonthlyCents, or both.',
  });

/* ───────────────────────────── clients ───────────────────────────── */

export const CreateClientRequestSchema = z.object({
  name: LabelSchema,
  company: LabelSchema.optional(),
  email: z.string().email().max(200).optional(),
  phone: TextSchema.max(60).optional(),
  country: TextSchema.max(80).optional(),
  address: LongTextSchema.optional(),
  notes: LongTextSchema.optional(),
  defaultCurrency: CurrencySchema.default('EUR'),
  ...Common,
});

export const UpdateClientRequestSchema = z
  .object({
    name: LabelSchema.optional(),
    company: LabelSchema.optional(),
    email: z.string().email().max(200).optional().or(z.literal('')),
    phone: TextSchema.max(60).optional(),
    country: TextSchema.max(80).optional(),
    address: LongTextSchema.optional(),
    notes: LongTextSchema.optional(),
    defaultCurrency: CurrencySchema.optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'An update must change at least one field.' });

/* ───────────────────────────── invoices ───────────────────────────── */

export const InvoiceLineItemInputSchema = z
  .object({
    id: z.string().max(64).optional(),
    description: LabelSchema,
    quantityMilli: z.number().int().min(0).max(1_000_000_000),
    unitPriceCents: Amount,
    taxRateBasisPoints: z.number().int().min(0).max(10_000).default(0),
  })
  .refine((v) => v.quantityMilli > 0, { message: 'Quantity must be greater than zero.', path: ['quantityMilli'] });

export const CreateInvoiceRequestSchema = z.object({
  clientId: z.string().max(64).optional(),
  clientName: LabelSchema,
  clientEmail: z.string().email().max(200).optional(),
  clientCompany: LabelSchema.optional(),
  clientAddress: LongTextSchema.optional(),
  currency: CurrencySchema.default('EUR'),
  issueDate: IsoDateSchema.optional(),
  dueDate: IsoDateSchema.optional(),
  lineItems: z.array(InvoiceLineItemInputSchema).min(1, 'An invoice needs at least one line item.').max(100),
  discountCents: Money.default(0),
  notes: LongTextSchema.optional(),
  paymentInstructions: LongTextSchema.optional(),
  status: z.enum(['draft', 'sent']).default('draft'),
  ...Common,
});

export const UpdateInvoiceRequestSchema = z
  .object({
    clientEmail: z.string().email().max(200).optional(),
    clientCompany: LabelSchema.optional(),
    clientAddress: LongTextSchema.optional(),
    issueDate: IsoDateSchema.optional(),
    dueDate: IsoDateSchema.optional(),
    lineItems: z.array(InvoiceLineItemInputSchema).min(1).max(100).optional(),
    discountCents: Money.optional(),
    notes: LongTextSchema.optional(),
    paymentInstructions: LongTextSchema.optional(),
    status: z.enum(['draft', 'sent', 'cancelled']).optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'An update must change at least one field.' });

export const RecordInvoicePaymentRequestSchema = z.object({
  amountCents: Amount,
  paidOn: IsoDateSchema.optional(),
  method: TextSchema.max(60).optional(),
  note: TextSchema.optional(),
  /** Create the linked income transaction. Default true. */
  createTransaction: z.boolean().default(true),
  account: LabelSchema.optional(),
  ...Common,
});

export const CancelInvoiceRequestSchema = z.object({
  reason: TextSchema.optional(),
  ...Common,
});

export const DuplicateInvoiceRequestSchema = z.object({
  clientId: z.string().max(64).optional(),
  clientName: LabelSchema.optional(),
  issueDate: IsoDateSchema.optional(),
  dueDate: IsoDateSchema.optional(),
  ...Common,
});

/* ───────────────────────────── recurring ───────────────────────────── */

export const CreateRecurringRuleRequestSchema = z.object({
  name: LabelSchema,
  amountCents: Amount,
  currency: CurrencySchema.default('EUR'),
  frequency: RecurrenceFrequencySchema,
  category: TextSchema.default('Other'),
  account: LabelSchema,
  scope: ScopeSchema.default('personal'),
  nextDueDate: IsoDateSchema,
  active: z.boolean().default(true),
  autoCreate: z.boolean().default(false),
  note: TextSchema.optional(),
  ...Common,
});

export const UpdateRecurringRuleRequestSchema = z
  .object({
    name: LabelSchema.optional(),
    amountCents: Amount.optional(),
    frequency: RecurrenceFrequencySchema.optional(),
    category: TextSchema.optional(),
    account: LabelSchema.optional(),
    scope: ScopeSchema.optional(),
    nextDueDate: IsoDateSchema.optional(),
    active: z.boolean().optional(),
    autoCreate: z.boolean().optional(),
    note: TextSchema.optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'An update must change at least one field.' });

/* ───────────────────────────── settings / attachments ───────────────────────────── */

export const UpdateSettingsRequestSchema = z
  .object({
    ownerName: z.string().max(120).optional(),
    businessName: z.string().max(160).optional(),
    businessAddress: LongTextSchema.optional(),
    businessEmail: z.string().email().max(200).optional().or(z.literal('')),
    businessPhone: TextSchema.max(60).optional(),
    businessTaxId: TextSchema.max(60).optional(),
    invoicePrefix: z.string().max(12).optional(),
    invoiceNextNumber: z.number().int().min(1).max(1_000_000_000).optional(),
    defaultCurrency: CurrencySchema.optional(),
    defaultInvoiceDueDays: z.number().int().min(0).max(365).optional(),
    defaultTaxRateBasisPoints: z.number().int().min(0).max(10_000).optional(),
    accountantMonthlyCents: Money.optional(),
    pensionReservePercent: z.number().min(0).max(100).optional(),
    taxReservePercent: z.number().min(0).max(100).optional(),
    driveReceiptFolderId: z.string().max(200).optional(),
    locale: z.enum(['en', 'sq']).optional(),
    ...Common,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'A settings update must change at least one field.' });

/**
 * Attach an existing Drive file to a transaction.
 *
 * Only the id crosses the wire. Name, MIME type and size are resolved
 * server-side from Drive, because a client-supplied name or type would be
 * untrusted metadata written straight into the ledger.
 */
export const AttachReceiptRequestSchema = z.object({
  fileId: z.string().min(1).max(300),
  ...Common,
});

export const DetachReceiptRequestSchema = z.object({ ...Common });

/* ───────────────────────────── response envelopes ───────────────────────────── */

/** Every mutation returns the canonical entity plus whether it was a replay. */
export const MutationResultSchema = <T extends z.ZodTypeAny>(entity: T) =>
  z.object({
    ok: z.literal(true),
    entity,
    /** True when the idempotency key replayed a previous successful result. */
    replayed: z.boolean().default(false),
    requestId: z.string().optional(),
  });

export { IdempotencyKeySchema } from './common.ts';
export { SyncVersionSchema } from './common.ts';

export type CreateTransactionRequest = z.infer<typeof CreateTransactionRequestSchema>;
export type UpdateTransactionRequest = z.infer<typeof UpdateTransactionRequestSchema>;
export type CreatePendingPaymentRequest = z.infer<typeof CreatePendingPaymentRequestSchema>;
export type UpdatePendingPaymentRequest = z.infer<typeof UpdatePendingPaymentRequestSchema>;
export type MarkPendingPaidRequest = z.infer<typeof MarkPendingPaidRequestSchema>;
export type CreateDebtRequest = z.infer<typeof CreateDebtRequestSchema>;
export type UpdateDebtRequest = z.infer<typeof UpdateDebtRequestSchema>;
export type RecordDebtPaymentRequest = z.infer<typeof RecordDebtPaymentRequestSchema>;
export type UpdateBudgetRequest = z.infer<typeof UpdateBudgetRequestSchema>;
export type UpdateCarGoalRequest = z.infer<typeof UpdateCarGoalRequestSchema>;
export type CreateClientRequest = z.infer<typeof CreateClientRequestSchema>;
export type UpdateClientRequest = z.infer<typeof UpdateClientRequestSchema>;
export type CreateInvoiceRequest = z.infer<typeof CreateInvoiceRequestSchema>;
export type UpdateInvoiceRequest = z.infer<typeof UpdateInvoiceRequestSchema>;
export type RecordInvoicePaymentRequest = z.infer<typeof RecordInvoicePaymentRequestSchema>;
export type CreateRecurringRuleRequest = z.infer<typeof CreateRecurringRuleRequestSchema>;
export type UpdateRecurringRuleRequest = z.infer<typeof UpdateRecurringRuleRequestSchema>;
export type UpdateSettingsRequest = z.infer<typeof UpdateSettingsRequestSchema>;
export type InvoiceLineItemInput = z.infer<typeof InvoiceLineItemInputSchema>;
export type RecordStatusValue = z.infer<typeof RecordStatusSchema>;
