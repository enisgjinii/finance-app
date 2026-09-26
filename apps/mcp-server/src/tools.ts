/**
 * MCP tool surface.
 *
 * Design rules enforced here:
 *  • Every schema names the unit and the currency explicitly. `amount` is a
 *    decimal monetary amount; `currency` is EUR or USD. Cents conversion
 *    happens once, in the adapter.
 *  • Destructive operations use honest names (`finance_void_transaction`,
 *    never `finance_delete_transaction`) and are annotated.
 *  • Each tool checks its own scope before touching the gateway.
 *  • Tools return structured JSON *and* a one-line summary.
 */
import { z } from 'zod';
import {
  driveIdFrom,
  hasScope,
  idempotencyKey,
  money,
  mutation,
  readOnly,
  requireScope,
  result,
  toCentsInput,
  unwrap,
  type GatewayCall,
  type Principal,
} from './adapter.ts';

const Currency = z.enum(['EUR', 'USD']);
type CurrencyCode = 'EUR' | 'USD';

/** Narrow an unknown arg to a currency code, defaulting to EUR. */
const currencyOf = (value: unknown): CurrencyCode => (value === 'USD' ? 'USD' : 'EUR');
const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Calendar date as YYYY-MM-DD.');
const Month = z.string().regex(/^\d{4}-\d{2}$/).describe('Calendar month as YYYY-MM.');
const Amount = z.number().positive().describe('Monetary amount as a positive decimal, in the stated currency. Converted to integer cents internally.');

/** Injected at build time so tests can drive the server with a stub gateway. */
export type ToolContext = { call: GatewayCall; principal: Principal };

type Tool = {
  scope: 'finance.read' | 'finance.write' | 'finance.invoices' | 'finance.admin';
  run: (ctx: ToolContext, args: Record<string, unknown>) => Promise<{ content: { type: 'text'; text: string }[]; structuredContent: unknown }>;
};

const limit = (value: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
};

const optional = (value: unknown): string | undefined => {
  const text = String(value ?? '').trim();
  return text.length ? text : undefined;
};

export const TOOLS: { name: string; scope: Tool['scope']; readOnly: boolean; destructive: boolean; title: string; description: string; schema: z.ZodRawShape; run: Tool['run'] }[] = [
  /* ─────────────────────────── read tools ─────────────────────────── */
  {
    name: 'finance_get_overview',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Finance overview',
    description:
      'Balances, available money, this month income/spending, pending receivables, debt remaining, car goal and budget health, all in integer cents. Use this first for any "how am I doing" question.',
    schema: {},
    async run(ctx) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/overview')));
      return result(
        data,
        `Balances: EUR ${money(Number(data.balances && (data.balances as Record<string, number>).EUR) || 0)} / USD ${money(Number(data.balances && (data.balances as Record<string, number>).USD) || 0)}. ` +
          `Available ${money(Number(data.availableMoneyCents) || 0)}. Month income ${money(Number(data.monthlyIncomeCents) || 0)}, spending ${money(Number(data.monthlySpendingCents) || 0)}. ` +
          `Pending receivables from ${Number(data.pendingClientCount) || 0} clients, debt remaining ${money(Number(data.debtRemainingCents) || 0)}.`,
      );
    },
  },
  {
    name: 'finance_list_transactions',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'List transactions',
    description:
      'List ledger transactions with filters. Amounts are decimal euros/dollars in `amount`; `total` and `page` describe the result window. Results are ordered newest first and pagination is deterministic.',
    schema: {
      month: Month.optional().describe('Restrict to one calendar month.'),
      startDate: IsoDate.optional().describe('Inclusive start of a date range.'),
      endDate: IsoDate.optional().describe('Inclusive end of a date range.'),
      account: z.string().max(120).optional().describe('Exact account name, e.g. "Paysera".'),
      category: z.string().max(200).optional().describe('Exact category name.'),
      type: z.enum(['income', 'expense', 'transfer', 'refund', 'pending', 'reconciliation', 'currencyExchange', 'cardHold']).optional(),
      scope: z.enum(['personal', 'business', 'mixed']).optional().describe('Restrict to a scope.'),
      search: z.string().max(200).optional().describe('Free-text match over description, account, category, note, client and project.'),
      page: z.number().int().min(1).max(10000).optional().describe('1-based page number.'),
      pageSize: z.number().int().min(1).max(200).optional().describe('Rows per page (default 50, max 200).'),
    },
    async run(ctx, args) {
      const page = await ctx.call(
        readOnly(ctx.principal, '/api/finance/transactions', {
          page: limit(args.page, 1, 10000, 1),
          pageSize: limit(args.pageSize, 1, 200, 50),
          ...(optional(args.month) ? { month: String(args.month) } : {}),
          ...(optional(args.startDate) ? { startDate: String(args.startDate) } : {}),
          ...(optional(args.endDate) ? { endDate: String(args.endDate) } : {}),
          ...(optional(args.account) ? { account: String(args.account) } : {}),
          ...(optional(args.category) ? { category: String(args.category) } : {}),
          ...(optional(args.type) ? { type: String(args.type) } : {}),
          ...(optional(args.scope) ? { scope: String(args.scope) } : {}),
          ...(optional(args.search) ? { search: String(args.search) } : {}),
        }),
      );
      const data = unwrap<{ items: Record<string, unknown>[]; total: number; page: number }>(page);
      const first = data.items[0];
      return result(
        data,
        `${data.items.length} of ${data.total} transactions (page ${data.page}).` +
          (first ? ` Most recent: ${String(first.description)} ${money(Math.round(Number(first.amount) * 100), String(first.currency) as 'EUR' | 'USD')} on ${String(first.date)}.` : ''),
      );
    },
  },
  {
    name: 'finance_get_transaction',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get one transaction',
    description: 'Fetch a single transaction by its id, including syncVersion, audit-relevant status and any receipt metadata.',
    schema: { id: z.string().min(1).max(80).describe('Transaction id, e.g. "tx_…" or a legacy id.') },
    async run(ctx, args) {
      const response = await ctx.call(readOnly(ctx.principal, '/api/finance/transactions', { id: String(args.id), pageSize: 1 }));
      const data = unwrap<{ items: Record<string, unknown>[] }>(response);
      const tx = data.items[0];
      if (!tx) throw new Error('Transaction not found.');
      return result(tx, `${String(tx.description)} — ${money(Math.round(Number(tx.amount) * 100), String(tx.currency) as 'EUR' | 'USD')} on ${String(tx.date)} from ${String(tx.account)} (${String(tx.type)}, status ${String(tx.status ?? 'active')}).`);
    },
  },
  {
    name: 'finance_get_accounts',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get accounts',
    description: 'All accounts with balances in integer cents. EUR and USD are reported separately and are never converted.',
    schema: {},
    async run(ctx) {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await ctx.call(readOnly(ctx.principal, '/api/finance/accounts')));
      const lines = data.items.map((a) => `${a.name}: ${money(Number(a.balanceCents), String(a.currency) as 'EUR' | 'USD')}${a.includeInTotal ? '' : ' (excluded from total)'}`);
      return result(data, `${data.items.length} accounts. ${lines.join('; ')}`);
    },
  },
  {
    name: 'finance_get_pending_payments',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get pending payments',
    description: 'Money expected from clients, with amounts in integer cents, grouped per currency by the caller. Includes due dates where known.',
    schema: {
      status: z.enum(['open', 'paid', 'cancelled']).optional().describe('Filter by status; omit for all rows.'),
      currency: Currency.optional().describe('Report only this currency. EUR and USD are never merged.'),
    },
    async run(ctx, args) {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await ctx.call(readOnly(ctx.principal, '/api/finance/pending')));
      let items = data.items;
      if (args.status) items = items.filter((p) => p.status === args.status);
      if (args.currency) items = items.filter((p) => p.currency === args.currency);
      const open = items.filter((p) => p.status === 'open');
      return result(
        { items },
        `${items.length} pending payments, ${open.length} open. ` +
          open.map((p) => `${p.client} ${money(Number(p.amountCents), String(p.currency) as 'EUR' | 'USD')}`).join('; '),
      );
    },
  },
  {
    name: 'finance_get_debts',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get debts',
    description: 'Outstanding debts with original amount, remaining amount in integer cents, interest and minimum payment.',
    schema: { status: z.enum(['active', 'closed', 'cancelled']).optional() },
    async run(ctx, args) {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await ctx.call(readOnly(ctx.principal, '/api/finance/debts')));
      const items = args.status ? data.items.filter((d) => d.status === args.status) : data.items;
      const total = items.reduce((sum, d) => sum + Number(d.remainingAmountCents), 0);
      return result({ items, totalRemainingCents: total }, `${items.length} debts, ${money(total)} remaining.`);
    },
  },
  {
    name: 'finance_get_budget',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get budget',
    description: 'Monthly budget: protected reserve and per-category limits vs actual spend, all in integer cents.',
    schema: {},
    async run(ctx) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/budget')));
      const categories = (data.categories as { name: string; limitCents: number; spentCents: number }[]) ?? [];
      return result(data, `Budget ${String(data.month)}: protected reserve ${money(Number(data.protectedReserveCents))}. ` + categories.map((c) => `${c.name} ${money(c.spentCents)}/${money(c.limitCents)}`).join('; '));
    },
  },
  {
    name: 'finance_get_car_goal',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get car goal',
    description: 'Car-fund progress with amounts in integer cents.',
    schema: {},
    async run(ctx) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/car-goal')));
      return result(data, `Car fund ${money(Number(data.currentCents))} of ${money(Number(data.targetCents))}, minimum ${money(Number(data.minimumMonthlyCents))} per month.`);
    },
  },
  {
    name: 'finance_get_analytics',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get analytics',
    description:
      'Derived analytics: year-to-date income/expense and savings rate, 30/90/180-day rolling figures, receivables aging, budget utilization, cash runway, projected end-of-month cash, car-goal projection, and income/expense breakdowns.',
    schema: { currency: Currency.optional().describe('Analyse this currency only. EUR and USD are never merged.') },
    async run(ctx, args) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/analytics-live', args.currency ? { currency: currencyOf(args.currency) } : {})));
      const ytd = data.ytd as { incomeCents: number; expenseCents: number; savingsRatePercent: number };
      return result(
        data,
        `YTD income ${money(ytd.incomeCents)}, expenses ${money(ytd.expenseCents)}, savings rate ${ytd.savingsRatePercent}%. ` +
          `Cash runway ${String(data.cashRunwayMonths ?? 'n/a')} months.`,
      );
    },
  },
  {
    name: 'finance_get_cashflow_forecast',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get cash-flow forecast',
    description:
      'Projected balances for the next 7, 30 and 90 days. Every line is labelled `known` (a dated obligation from real data) or `estimated` (a trailing average), and `confidence` reports how much of the horizon is backed by real data. This is a projection, not a promise.',
    schema: { currency: Currency.optional() },
    async run(ctx, args) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/forecast', args.currency ? { currency: currencyOf(args.currency) } : {})));
      const horizons = data.horizons as { days: number; projectedBalanceCents: number; confidence: number; estimatedSharePercent: number }[];
      return result(
        data,
        horizons.map((h) => `${h.days}d: ${money(h.projectedBalanceCents)} (${h.confidence}% backed by real data, ${h.estimatedSharePercent}% estimated)`).join(' | '),
      );
    },
  },
  {
    name: 'finance_search',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Search finance records',
    description: 'Bounded free-text search across transactions, invoices, pending payments, debts and clients. Returns grouped hits with amounts in integer cents.',
    schema: { q: z.string().min(1).max(200).describe('Search text.'), limit: z.number().int().min(1).max(50).optional() },
    async run(ctx, args) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/search', { q: String(args.q), limit: limit(args.limit, 1, 50, 20) })));
      const groups = data.groups as { kind: string; items: unknown[] }[];
      return result(data, `${Number(data.total)} result(s) for "${String(args.q)}": ` + groups.map((g) => `${g.kind} (${g.items.length})`).join(', '));
    },
  },
  {
    name: 'finance_list_clients',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'List clients',
    description: 'Client records with lifetime revenue, amounts billed/paid and outstanding, all in integer cents.',
    schema: { search: z.string().max(200).optional() },
    async run(ctx, args) {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await ctx.call(readOnly(ctx.principal, '/api/finance/clients')));
      const items = args.search ? data.items.filter((c) => JSON.stringify(c).toLowerCase().includes(String(args.search).toLowerCase())) : data.items;
      return result({ items }, `${items.length} clients: ` + items.map((c) => String(c.name)).join(', '));
    },
  },
  {
    name: 'finance_get_client',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get one client',
    description: 'A single client with total billed, total paid, outstanding and invoice count.',
    schema: { id: z.string().min(1).max(80) },
    async run(ctx, args) {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await ctx.call(readOnly(ctx.principal, '/api/finance/clients')));
      const client = data.items.find((c) => c.id === args.id);
      if (!client) throw new Error('Client not found.');
      return result(client, `${String(client.name)}: billed ${money(Number(client.totalBilledCents) || 0)}, paid ${money(Number(client.totalPaidCents) || 0)}, outstanding ${money(Number(client.outstandingCents) || 0)}.`);
    },
  },
  {
    name: 'invoice_list',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'List invoices',
    description: 'Invoices with line items and totals in integer cents, plus aggregate billed/paid/outstanding for the page.',
    schema: {
      status: z.enum(['draft', 'sent', 'viewed', 'partially_paid', 'paid', 'overdue', 'cancelled']).optional(),
      clientId: z.string().max(80).optional(),
      search: z.string().max(200).optional().describe('Match invoice number, client name, company or email.'),
      page: z.number().int().min(1).optional(),
      pageSize: z.number().int().min(1).max(200).optional(),
    },
    async run(ctx, args) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/invoices', {
        page: limit(args.page, 1, 10000, 1),
        pageSize: limit(args.pageSize, 1, 200, 50),
        ...(args.status ? { status: String(args.status) } : {}),
        ...(args.clientId ? { clientId: String(args.clientId) } : {}),
        ...(args.search ? { search: String(args.search) } : {}),
      })));
      const items = data.items as { invoiceNumber: string; clientName: string; remainingCents: number; currency: string; status: string }[];
      return result(data, `${items.length} of ${Number(data.total)} invoices. Outstanding ${money(Number((data.totals as Record<string, number>).outstandingCents) || 0)}. ` + items.map((i) => `${i.invoiceNumber} ${i.clientName} ${i.status}`).join('; '));
    },
  },
  {
    name: 'invoice_get',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get one invoice',
    description: 'A single invoice with every line item, subtotal, tax, discount, total, amount paid and remaining — all in integer cents.',
    schema: { id: z.string().min(1).max(80) },
    async run(ctx, args) {
      const data = unwrap<{ items: Record<string, unknown>[] }>(await ctx.call(readOnly(ctx.principal, '/api/finance/invoices', { id: String(args.id), pageSize: 1 })));
      const invoice = data.items[0];
      if (!invoice) throw new Error('Invoice not found.');
      return result(invoice, `${String(invoice.invoiceNumber)} for ${String(invoice.clientName)}: total ${money(Number(invoice.totalCents), String(invoice.currency) as 'EUR' | 'USD')}, remaining ${money(Number(invoice.remainingCents), String(invoice.currency) as 'EUR' | 'USD')} (${String(invoice.status)}).`);
    },
  },
  {
    name: 'finance_get_audit_log',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get audit log',
    description: 'Recent write operations: entity, action, timestamp, actor, request id and version transition. Useful for confirming that a write actually landed.',
    schema: { limit: z.number().int().min(1).max(200).optional() },
    async run(ctx, args) {
      const data = unwrap<{ items: Record<string, unknown>[]; total: number }>(await ctx.call(readOnly(ctx.principal, '/api/finance/audit', { limit: limit(args.limit, 1, 200, 50) })));
      return result(data, `${data.items.length} of ${data.total} audit entries. Most recent: ` + data.items.slice(0, 3).map((e) => `${e.action} ${e.entityType}/${e.entityId}`).join('; '));
    },
  },

  /* ─────────────────────────── write tools ─────────────────────────── */
  {
    name: 'finance_add_transaction',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Add a transaction',
    description:
      'Record a transaction. `amount` is a positive decimal amount in `currency` (EUR or USD) and is stored as integer cents; EUR and USD are never converted. ' +
      'Use type=transfer with `destinationAccount` for a transfer. Use type=currencyExchange with `destinationAccount`, `destinationAmount`, `destinationCurrency` and the `appliedRate` you actually received — the rate is never fetched or invented. ' +
      'Idempotent: repeating the call with the same `idempotencyKey` never creates a second row.',
    schema: {
      type: z.enum(['income', 'expense', 'transfer', 'refund', 'currencyExchange']).describe('Transaction type.'),
      amount: Amount,
      currency: Currency.default('EUR').describe('Currency of `amount`.'),
      date: IsoDate.describe('Value date of the transaction.'),
      description: z.string().min(1).max(120).describe('Short human description, e.g. "Dinner with client".'),
      account: z.string().min(1).max(120).describe('Account the money left, e.g. "Paysera" or "Cash".'),
      category: z.string().min(1).max(200).default('Other').describe('Category, e.g. "Food & Restaurants" or "Freelance / Client".'),
      scope: z.enum(['personal', 'business', 'mixed']).default('personal').describe('Whose money this is.'),
      note: z.string().max(500).optional(),
      client: z.string().max(120).optional().describe('Client this relates to.'),
      project: z.string().max(120).optional(),
      destinationAccount: z.string().max(120).optional().describe('Required for transfer and currencyExchange.'),
      destinationAmount: z.number().positive().optional().describe('Required for currencyExchange: amount actually received, in destinationCurrency.'),
      destinationCurrency: Currency.optional().describe('Required for currencyExchange; must differ from `currency`.'),
      appliedRate: z.number().positive().max(1_000_000).optional().describe('Required for currencyExchange: the rate you actually got. Never fetched or invented.'),
      idempotencyKey: z.string().min(8).max(128).optional().describe('Supply to make the call safely retryable.'),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const currency = currencyOf(args.currency);
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', '/api/finance/transactions', {
            type: args.type,
            amountCents: toCentsInput(Number(args.amount), currency),
            currency,
            date: args.date,
            description: args.description,
            account: args.account,
            category: args.category ?? 'Other',
            scope: args.scope ?? 'personal',
            note: optional(args.note),
            client: optional(args.client),
            project: optional(args.project),
            destinationAccount: optional(args.destinationAccount),
            destinationAmountCents: args.destinationAmount === undefined ? undefined : toCentsInput(Number(args.destinationAmount), (args.destinationCurrency as 'EUR' | 'USD') ?? 'EUR'),
            destinationCurrency: args.destinationCurrency,
            appliedRate: args.appliedRate,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('tx'),
          }),
        ),
      );
      return result(entity, `Recorded ${money(Math.round(Number(entity.amount) * 100), String(entity.currency) as 'EUR' | 'USD')} ${String(entity.type)} for ${String(entity.description)} from ${String(entity.account)} (id ${String(entity.id)}).`);
    },
  },
  {
    name: 'finance_update_transaction',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Update a transaction',
    description:
      'Edit an app-created transaction. Only `active` transactions can be edited. Pass `expectedSyncVersion` from a prior read to avoid overwriting a concurrent change — a stale version is rejected with `version_conflict` rather than silently applied.',
    schema: {
      id: z.string().min(1).max(80),
      amount: Amount.optional(),
      date: IsoDate.optional(),
      description: z.string().min(1).max(120).optional(),
      account: z.string().min(1).max(120).optional(),
      category: z.string().min(1).max(200).optional(),
      scope: z.enum(['personal', 'business', 'mixed']).optional(),
      note: z.string().max(500).optional(),
      client: z.string().max(120).optional(),
      project: z.string().max(120).optional(),
      expectedSyncVersion: z.number().int().min(0).optional().describe('Version the caller last read. Reject the write if the record moved on.'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const currency = 'EUR' as const;
      const body: Record<string, unknown> = {
        date: args.date,
        description: optional(args.description),
        account: optional(args.account),
        category: optional(args.category),
        scope: args.scope,
        note: args.note,
        client: args.client,
        project: args.project,
        expectedSyncVersion: args.expectedSyncVersion,
        idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('txu'),
      };
      if (args.amount !== undefined) body.amountCents = toCentsInput(Number(args.amount), currency);
      const entity = unwrap<Record<string, unknown>>(await ctx.call(mutation(ctx.principal, 'PATCH', `/api/finance/transactions/${encodeURIComponent(String(args.id))}`, body)));
      return result(entity, `Updated transaction ${String(entity.id)}: now ${money(Math.round(Number(entity.amount) * 100), String(entity.currency) as 'EUR' | 'USD')} ${String(entity.description)} (version ${String(entity.syncVersion)}).`);
    },
  },
  {
    name: 'finance_attach_receipt',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Attach a receipt to a transaction',
    description:
      'Attach an existing Google Drive file to a transaction by its file id. Only the id is sent: the name, MIME type and size are read from Drive by the server, so what you record about the file is what Drive actually holds. Accepted as a bare id or as a drive.google.com link. The file itself never passes through this server and is never made public.',
    schema: {
      id: z.string().min(1).max(80).describe('The transaction to attach to.'),
      // Deliberately permissive: the tool normalises and checks this itself, so a
      // pasted link or a too-short token gets one actionable message instead of a
      // schema length error. See `driveIdFrom`.
      fileId: z.string().min(1).max(400).describe('A Drive file id, or a drive.google.com link containing one. A bare id must be at least 25 characters.'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      // Accept a pasted link here too, so the caller does not have to extract the
      // id by hand before calling.
      const fileId = driveIdFrom(String(args.fileId));
      if (!fileId) {
        return result({ attached: false }, `"${String(args.fileId)}" is not a Drive file id or link. Pass the id, or a link such as https://drive.google.com/file/d/<ID>/view`);
      }
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/transactions/${encodeURIComponent(String(args.id))}/attachment`, {
            fileId,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('att'),
          }),
        ),
      );
      const attachment = entity.attachment as { fileName?: string; mimeType?: string; size?: number } | undefined;
      return result(
        { attached: true, transactionId: entity.id, attachment },
        `Attached ${attachment?.fileName ?? fileId} (${attachment?.mimeType ?? 'unknown type'}) to transaction ${String(entity.id)}. Only metadata was stored; the file stays in Drive.`,
      );
    },
  },
  {
    name: 'finance_detach_receipt',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Remove a receipt reference from a transaction',
    description:
      'Remove the receipt reference from a transaction. The file in Drive is NOT deleted — only the reference on the record is cleared, and the action is written to the audit log. Void the transaction instead if the whole record is wrong.',
    schema: {
      id: z.string().min(1).max(80),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'DELETE', `/api/finance/transactions/${encodeURIComponent(String(args.id))}/attachment`, {
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('det'),
          }),
        ),
      );
      return result(entity, `Removed the receipt reference from transaction ${String(entity.id)}. The file in Drive was not touched.`);
    },
  },
  {
    name: 'finance_void_transaction',
    scope: 'finance.write',
    readOnly: false,
    destructive: true,
    title: 'Void a transaction',
    description:
      'Void (reverse) a transaction. The row is never deleted: it is marked `void`, removed from every total, and the action is written to the audit log. This is the correct way to correct a mistake — there is no hard delete.',
    schema: {
      id: z.string().min(1).max(80),
      reason: z.string().max(500).optional().describe('Why it is being voided. Stored on the record and in the audit log.'),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/transactions/${encodeURIComponent(String(args.id))}/void`, {
            reason: optional(args.reason),
            expectedSyncVersion: args.expectedSyncVersion,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('txv'),
          }),
        ),
      );
      return result(entity, `Voided transaction ${String(entity.id)} (${String(entity.description)}). The row is retained as void and no longer affects totals.`);
    },
  },
  {
    name: 'finance_create_pending_payment',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Create a pending payment',
    description: 'Record money expected from a client. `amount` is a positive decimal amount in `currency` (EUR or USD). Status starts as `open` and appears in the dashboard receivables and the cash-flow forecast.',
    schema: {
      client: z.string().min(1).max(120).describe('Client name.'),
      amount: Amount,
      currency: Currency.default('EUR'),
      addedAt: IsoDate.describe('Date the expectation was recorded.'),
      dueDate: IsoDate.optional().describe('When the money is expected. Drives forecast and receivables aging.'),
      note: z.string().max(500).optional(),
      priority: z.string().max(40).optional(),
      account: z.string().max(120).optional().describe('Account the money will land in.'),
      clientId: z.string().max(80).optional(),
      project: z.string().max(120).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const currency = currencyOf(args.currency);
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', '/api/finance/pending', {
            client: args.client,
            amountCents: toCentsInput(Number(args.amount), currency),
            currency,
            addedAt: args.addedAt,
            dueDate: args.dueDate,
            note: optional(args.note),
            priority: optional(args.priority),
            account: optional(args.account),
            clientId: optional(args.clientId),
            project: optional(args.project),
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('pend'),
          }),
        ),
      );
      return result(entity, `Recorded ${money(Number(entity.amountCents), currency)} pending from ${String(entity.client)} (id ${String(entity.id)}).`);
    },
  },
  {
    name: 'finance_update_pending_payment',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Update a pending payment',
    description: 'Edit an open pending payment. Settled or cancelled rows cannot be edited.',
    schema: {
      id: z.string().min(1).max(80),
      client: z.string().min(1).max(120).optional(),
      amount: Amount.optional(),
      dueDate: IsoDate.optional(),
      note: z.string().max(500).optional(),
      priority: z.string().max(40).optional(),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const body: Record<string, unknown> = {
        client: optional(args.client),
        dueDate: args.dueDate,
        note: args.note,
        priority: optional(args.priority),
        expectedSyncVersion: args.expectedSyncVersion,
        idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('pendu'),
      };
      if (args.amount !== undefined) body.amountCents = toCentsInput(Number(args.amount), 'EUR');
      const entity = unwrap<Record<string, unknown>>(await ctx.call(mutation(ctx.principal, 'PATCH', `/api/finance/pending/${encodeURIComponent(String(args.id))}`, body)));
      return result(entity, `Updated pending payment ${String(entity.id)}: ${money(Number(entity.amountCents), String(entity.currency) as 'EUR' | 'USD')} from ${String(entity.client)}.`);
    },
  },
  {
    name: 'finance_mark_pending_paid',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Mark a pending payment as paid',
    description:
      'Settle a pending payment. By default this also creates exactly one linked income transaction for the amount received. Repeating the call is safe: it never creates a second transaction. Set `createTransaction` to false when the income is recorded elsewhere.',
    schema: {
      id: z.string().min(1).max(80),
      paidOn: IsoDate.optional().describe('Date the money arrived. Defaults to today.'),
      amount: Amount.optional().describe('Amount actually received. Defaults to the full expected amount.'),
      createTransaction: z.boolean().default(true).describe('Create the linked income transaction.'),
      account: z.string().max(120).optional().describe('Account the money landed in.'),
      note: z.string().max(500).optional(),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const payload = unwrap<{ entity: Record<string, unknown>; transaction: Record<string, unknown> | null }>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/pending/${encodeURIComponent(String(args.id))}/mark-paid`, {
            paidOn: args.paidOn,
            amountCents: args.amount === undefined ? undefined : toCentsInput(Number(args.amount), 'EUR'),
            createTransaction: args.createTransaction !== false,
            account: optional(args.account),
            note: optional(args.note),
            expectedSyncVersion: args.expectedSyncVersion,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('pendp'),
          }),
        ),
      );
      return result(
        payload,
        `Marked ${String(payload.entity.client)} paid (${money(Number(payload.entity.amountCents), String(payload.entity.currency) as 'EUR' | 'USD')}). ` +
          (payload.transaction ? `Linked income transaction ${String(payload.transaction.id)} created.` : 'No income transaction was created.'),
      );
    },
  },
  {
    name: 'finance_create_debt',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Create a debt',
    description: 'Record money owed. `originalAmount` is a positive decimal amount in EUR (integer cents internally). The full payment history is preserved.',
    schema: {
      creditor: z.string().min(1).max(120),
      originalAmount: Amount.describe('Total amount owed, as a positive decimal in EUR.'),
      type: z.string().max(80).default('personal'),
      interestRate: z.number().min(0).max(1000).default(0).describe('Annual interest rate as a percentage, e.g. 12.5 for 12.5%.'),
      minimumPayment: z.number().min(0).default(0).describe('Minimum monthly payment, as a decimal in EUR.'),
      dueDate: IsoDate.optional(),
      priority: z.string().max(40).optional(),
      note: z.string().max(500).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', '/api/finance/debts', {
            creditor: args.creditor,
            originalAmountCents: toCentsInput(Number(args.originalAmount), 'EUR'),
            type: args.type ?? 'personal',
            interestRate: args.interestRate ?? 0,
            minimumPaymentCents: Math.round(Number(args.minimumPayment ?? 0) * 100),
            dueDate: args.dueDate,
            priority: optional(args.priority),
            note: optional(args.note),
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('debt'),
          }),
        ),
      );
      return result(entity, `Recorded a debt of ${money(Number(entity.originalAmountCents))} to ${String(entity.creditor)} (id ${String(entity.id)}).`);
    },
  },
  {
    name: 'finance_record_debt_payment',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Record a debt payment',
    description: 'Reduce a debt by a payment. `amount` is a positive decimal amount in EUR and cannot exceed the remaining balance. Set `createTransaction` to also record a matching expense in the ledger.',
    schema: {
      id: z.string().min(1).max(80),
      amount: Amount.describe('Payment amount, as a positive decimal in EUR.'),
      paidOn: IsoDate.optional(),
      note: z.string().max(500).optional(),
      createTransaction: z.boolean().default(false).describe('Also create a matching expense transaction.'),
      account: z.string().max(120).optional(),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const payload = unwrap<{ entity: Record<string, unknown>; transaction: Record<string, unknown> | null }>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/debts/${encodeURIComponent(String(args.id))}/payment`, {
            amountCents: toCentsInput(Number(args.amount), 'EUR'),
            paidOn: args.paidOn,
            note: optional(args.note),
            createTransaction: args.createTransaction === true,
            account: optional(args.account),
            expectedSyncVersion: args.expectedSyncVersion,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('debtp'),
          }),
        ),
      );
      return result(
        payload,
        `Paid ${money(Number(args.amount), 'EUR')} to ${String(payload.entity.creditor)}. ${money(Number(payload.entity.remainingAmountCents))} remains.` +
          (payload.transaction ? ' A matching expense transaction was created.' : ''),
      );
    },
  },
  {
    name: 'finance_update_budget',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Update budget limits',
    description:
      'Change budget category limits and/or the protected reserve. Every value is a positive decimal amount in EUR. Category names must already exist in the sheet; an unknown name is rejected rather than creating a row. The formula-driven spend column is never modified.',
    schema: {
      categoryLimits: z.record(z.string().max(120), z.number().min(0)).optional().describe('Map of existing category name to new monthly limit in EUR.'),
      protectedReserve: z.number().min(0).optional().describe('New protected reserve in EUR.'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const limits = args.categoryLimits as Record<string, number> | undefined;
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'PATCH', '/api/finance/budget', {
            categoryLimits: limits ? Object.fromEntries(Object.entries(limits).map(([k, v]) => [k, toCentsInput(Number(v), 'EUR')])) : undefined,
            protectedReserveCents: args.protectedReserve === undefined ? undefined : toCentsInput(Number(args.protectedReserve), 'EUR'),
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('budget'),
          }),
        ),
      );
      return result(entity, `Budget updated. Protected reserve ${money(Number(entity.protectedReserveCents))}. ` + ((entity.categories as { name: string; limitCents: number }[]) ?? []).map((c) => `${c.name} ${money(c.limitCents)}`).join('; '));
    },
  },
  {
    name: 'finance_update_car_goal',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Update the car goal',
    description: 'Change the car-fund target and/or the minimum monthly contribution, as positive decimal amounts in EUR. The derived current balance is never written.',
    schema: {
      target: z.number().min(0).optional().describe('New target in EUR.'),
      minimumMonthly: z.number().min(0).optional().describe('New minimum monthly contribution in EUR.'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'PATCH', '/api/finance/car-goal', {
            targetCents: args.target === undefined ? undefined : toCentsInput(Number(args.target), 'EUR'),
            minimumMonthlyCents: args.minimumMonthly === undefined ? undefined : toCentsInput(Number(args.minimumMonthly), 'EUR'),
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('car'),
          }),
        ),
      );
      return result(entity, `Car goal: target ${money(Number(entity.targetCents))}, current ${money(Number(entity.currentCents))}, minimum ${money(Number(entity.minimumMonthlyCents))} per month.`);
    },
  },

  /* ─────────────────────────── invoice tools ─────────────────────────── */
  {
    name: 'invoice_create',
    scope: 'finance.invoices',
    readOnly: false,
    destructive: false,
    title: 'Create an invoice',
    description:
      'Create an invoice. `unitPrice` is a positive decimal price per unit in `currency` (EUR or USD); `quantity` may be fractional; `taxRatePercent` is a percentage. Totals are computed in integer cents, so the arithmetic is exact. The invoice is numbered from the configured prefix and counter.',
    schema: {
      clientName: z.string().min(1).max(120),
      clientId: z.string().max(80).optional().describe('Reuse an existing client instead of creating a new one.'),
      clientEmail: z.string().max(200).optional(),
      clientCompany: z.string().max(160).optional(),
      clientAddress: z.string().max(2000).optional(),
      currency: Currency.default('EUR'),
      issueDate: IsoDate.optional().describe('Defaults to today.'),
      dueDate: IsoDate.optional().describe('Defaults to issue date + the configured payment terms.'),
      lineItems: z
        .array(
          z.object({
            description: z.string().min(1).max(200),
            quantity: z.number().positive().describe('Units, may be fractional (e.g. 1.5).'),
            unitPrice: Amount.describe('Price per unit, as a positive decimal in the invoice currency.'),
            taxRatePercent: z.number().min(0).max(100).default(0).describe('Tax on this line, as a percentage.'),
          }),
        )
        .min(1)
        .describe('At least one line item is required.'),
      discount: z.number().min(0).default(0).describe('Whole-invoice discount as a decimal in the invoice currency.'),
      notes: z.string().max(2000).optional(),
      paymentInstructions: z.string().max(2000).optional(),
      status: z.enum(['draft', 'sent']).default('draft').describe('`sent` makes the invoice payable.'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.invoices');
      const currency = currencyOf(args.currency);
      const items = args.lineItems as { description: string; quantity: number; unitPrice: number; taxRatePercent?: number }[];
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', '/api/finance/invoices', {
            clientName: args.clientName,
            clientId: optional(args.clientId),
            clientEmail: optional(args.clientEmail),
            clientCompany: optional(args.clientCompany),
            clientAddress: optional(args.clientAddress),
            currency,
            issueDate: args.issueDate,
            dueDate: args.dueDate,
            lineItems: items.map((item) => ({
              description: item.description,
              quantityMilli: Math.round(Number(item.quantity) * 1000),
              unitPriceCents: toCentsInput(Number(item.unitPrice), currency),
              taxRateBasisPoints: Math.round(Number(item.taxRatePercent ?? 0) * 100),
            })),
            discountCents: toCentsInput(Number(args.discount ?? 0), currency),
            notes: optional(args.notes),
            paymentInstructions: optional(args.paymentInstructions),
            status: args.status ?? 'draft',
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('inv'),
          }),
        ),
      );
      return result(entity, `Created invoice ${String(entity.invoiceNumber)} for ${String(entity.clientName)}: total ${money(Number(entity.totalCents), String(entity.currency) as 'EUR' | 'USD')}, due ${String(entity.dueDate)} (${String(entity.status)}).`);
    },
  },
  {
    name: 'invoice_update',
    scope: 'finance.invoices',
    readOnly: false,
    destructive: false,
    title: 'Update a draft or sent invoice',
    description: 'Edit an invoice that is neither `paid` nor `cancelled`. Supplying `lineItems` replaces the whole set. A new total below the amount already paid is rejected.',
    schema: {
      id: z.string().min(1).max(80),
      clientEmail: z.string().max(200).optional(),
      clientCompany: z.string().max(160).optional(),
      issueDate: IsoDate.optional(),
      dueDate: IsoDate.optional(),
      lineItems: z
        .array(z.object({ description: z.string().min(1).max(200), quantity: z.number().positive(), unitPrice: Amount, taxRatePercent: z.number().min(0).max(100).default(0) }))
        .min(1)
        .optional(),
      discount: z.number().min(0).optional(),
      notes: z.string().max(2000).optional(),
      paymentInstructions: z.string().max(2000).optional(),
      status: z.enum(['draft', 'sent', 'cancelled']).optional(),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.invoices');
      const items = args.lineItems as { description: string; quantity: number; unitPrice: number; taxRatePercent?: number }[] | undefined;
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'PATCH', `/api/finance/invoices/${encodeURIComponent(String(args.id))}`, {
            clientEmail: optional(args.clientEmail),
            clientCompany: optional(args.clientCompany),
            issueDate: args.issueDate,
            dueDate: args.dueDate,
            lineItems: items?.map((item) => ({
              description: item.description,
              quantityMilli: Math.round(Number(item.quantity) * 1000),
              unitPriceCents: toCentsInput(Number(item.unitPrice), 'EUR'),
              taxRateBasisPoints: Math.round(Number(item.taxRatePercent ?? 0) * 100),
            })),
            discountCents: args.discount === undefined ? undefined : toCentsInput(Number(args.discount), 'EUR'),
            notes: args.notes,
            paymentInstructions: optional(args.paymentInstructions),
            status: args.status,
            expectedSyncVersion: args.expectedSyncVersion,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('invu'),
          }),
        ),
      );
      return result(entity, `Updated invoice ${String(entity.invoiceNumber)}: total ${money(Number(entity.totalCents), String(entity.currency) as 'EUR' | 'USD')}, remaining ${money(Number(entity.remainingCents), String(entity.currency) as 'EUR' | 'USD')}.`);
    },
  },
  {
    name: 'invoice_mark_paid',
    scope: 'finance.invoices',
    readOnly: false,
    destructive: false,
    title: 'Mark an invoice paid in full',
    description:
      'Settle an invoice in one call. `amount` is a positive decimal amount in the invoice currency (EUR or USD) and must cover the remaining balance. Exactly one linked income transaction is created when the invoice settles — never more than once.',
    schema: {
      id: z.string().min(1).max(80),
      amount: Amount.describe('Amount received, as a positive decimal in the invoice currency. Must cover the remainder.'),
      paidOn: IsoDate.optional(),
      method: z.string().max(60).optional().describe('e.g. "Bank transfer".'),
      note: z.string().max(500).optional(),
      createTransaction: z.boolean().default(true).describe('Create the linked income transaction on settlement.'),
      account: z.string().max(120).optional(),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.invoices');
      const payload = unwrap<{ entity: Record<string, unknown>; transaction: Record<string, unknown> | null }>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/invoices/${encodeURIComponent(String(args.id))}/payment`, {
            amountCents: toCentsInput(Number(args.amount), 'EUR'),
            paidOn: args.paidOn,
            method: optional(args.method),
            note: optional(args.note),
            createTransaction: args.createTransaction !== false,
            account: optional(args.account),
            expectedSyncVersion: args.expectedSyncVersion,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('invpay'),
          }),
        ),
      );
      return result(
        payload,
        `Invoice ${String(payload.entity.invoiceNumber)} is now ${String(payload.entity.status)}; remaining ${money(Number(payload.entity.remainingCents), String(payload.entity.currency) as 'EUR' | 'USD')}.` +
          (payload.transaction ? ` Linked income transaction ${String(payload.transaction.id)} created.` : ''),
      );
    },
  },
  {
    name: 'invoice_record_partial_payment',
    scope: 'finance.invoices',
    readOnly: false,
    destructive: false,
    title: 'Record a partial invoice payment',
    description: 'Record a payment smaller than the remaining balance. `amount` is a positive decimal amount in the invoice currency (EUR or USD). The invoice becomes `partially_paid` and the remaining amount is reduced. No income transaction is created until the invoice is fully settled.',
    schema: {
      id: z.string().min(1).max(80),
      amount: Amount.describe('Amount received, as a positive decimal in the invoice currency.'),
      paidOn: IsoDate.optional(),
      method: z.string().max(60).optional(),
      note: z.string().max(500).optional(),
      expectedSyncVersion: z.number().int().min(0).optional(),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.invoices');
      const payload = unwrap<{ entity: Record<string, unknown>; transaction: Record<string, unknown> | null }>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/invoices/${encodeURIComponent(String(args.id))}/payment`, {
            amountCents: toCentsInput(Number(args.amount), 'EUR'),
            paidOn: args.paidOn,
            method: optional(args.method),
            note: optional(args.note),
            createTransaction: false,
            expectedSyncVersion: args.expectedSyncVersion,
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('invpart'),
          }),
        ),
      );
      return result(payload, `Invoice ${String(payload.entity.invoiceNumber)} is ${String(payload.entity.status)}; ${money(Number(payload.entity.remainingCents), String(payload.entity.currency) as 'EUR' | 'USD')} still outstanding.`);
    },
  },
  {
    name: 'invoice_cancel',
    scope: 'finance.invoices',
    readOnly: false,
    destructive: true,
    title: 'Cancel an invoice',
    description: 'Cancel an invoice that has no recorded payments. The record is retained with status `cancelled` and the action is audited. An invoice with payments must not be cancelled.',
    schema: { id: z.string().min(1).max(80), reason: z.string().max(500).optional() },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.invoices');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/invoices/${encodeURIComponent(String(args.id))}/cancel`, {
            reason: optional(args.reason),
            idempotencyKey: idempotencyKey('invc'),
          }),
        ),
      );
      return result(entity, `Cancelled invoice ${String(entity.invoiceNumber)}. The record is retained as cancelled.`);
    },
  },
  {
    name: 'invoice_duplicate',
    scope: 'finance.invoices',
    readOnly: false,
    destructive: false,
    title: 'Duplicate an invoice',
    description: 'Create a fresh draft copy of an invoice with a new number. Payments are not copied.',
    schema: { id: z.string().min(1).max(80), issueDate: IsoDate.optional(), dueDate: IsoDate.optional() },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.invoices');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', `/api/finance/invoices/${encodeURIComponent(String(args.id))}/duplicate`, {
            issueDate: args.issueDate,
            dueDate: args.dueDate,
            idempotencyKey: idempotencyKey('invd'),
          }),
        ),
      );
      return result(entity, `Duplicated into draft invoice ${String(entity.invoiceNumber)} for ${String(entity.clientName)}, total ${money(Number(entity.totalCents), String(entity.currency) as 'EUR' | 'USD')}.`);
    },
  },

  /* ─────────────────────────── admin tools ─────────────────────────── */
  {
    name: 'finance_create_client',
    scope: 'finance.write',
    readOnly: false,
    destructive: false,
    title: 'Create a client',
    description: 'Create a reusable client record. Clients can then be attached to invoices, income and pending payments.',
    schema: {
      name: z.string().min(1).max(120),
      company: z.string().max(160).optional(),
      email: z.string().email().max(200).optional(),
      phone: z.string().max(60).optional(),
      country: z.string().max(80).optional(),
      address: z.string().max(2000).optional(),
      notes: z.string().max(2000).optional(),
      defaultCurrency: Currency.default('EUR'),
      idempotencyKey: z.string().min(8).max(128).optional(),
    },
    async run(ctx, args) {
      requireScope(ctx.principal, 'finance.write');
      const entity = unwrap<Record<string, unknown>>(
        await ctx.call(
          mutation(ctx.principal, 'POST', '/api/finance/clients', {
            name: args.name,
            company: optional(args.company),
            email: optional(args.email),
            phone: optional(args.phone),
            country: optional(args.country),
            address: optional(args.address),
            notes: optional(args.notes),
            defaultCurrency: args.defaultCurrency ?? 'EUR',
            idempotencyKey: (args.idempotencyKey as string) ?? idempotencyKey('client'),
          }),
        ),
      );
      return result(entity, `Created client ${String(entity.name)} (id ${String(entity.id)}).`);
    },
  },
  {
    name: 'finance_get_settings',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get settings',
    description: 'Read the business identity, invoice numbering and tax settings. Secrets are never part of settings and are never returned.',
    schema: {},
    async run(ctx) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/settings')));
      return result(data, `Business "${String(data.businessName)}", invoice prefix ${String(data.invoicePrefix)} next number ${String(data.invoiceNextNumber)}, default currency ${String(data.defaultCurrency)}.`);
    },
  },
  {
    name: 'finance_get_service_health',
    scope: 'finance.read',
    readOnly: true,
    destructive: false,
    title: 'Get service health',
    description: 'Report whether writes are enabled and why, plus whether authentication and the Sheets upstream are configured. Use this to explain a `writes_disabled` error.',
    schema: {},
    async run(ctx) {
      const data = unwrap<Record<string, unknown>>(await ctx.call(readOnly(ctx.principal, '/api/finance/health')));
      return result(data, `Writes ${data.writesEnabled ? 'enabled' : 'DISABLED'}${data.writeBlockReason ? ` (${String(data.writeBlockReason)})` : ''}. Auth configured: ${String(data.authConfigured)}. Sheets configured: ${String(data.financeConfigured)}.`);
    },
  },
];

export const TOOL_INDEX = new Map(TOOLS.map((tool) => [tool.name, tool]));

/** Tools the principal is allowed to see at all. */
export const visibleTools = (principal: Principal) => TOOLS.filter((tool) => hasScope(principal, tool.scope));
