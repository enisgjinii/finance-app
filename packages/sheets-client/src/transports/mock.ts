import {
  addMonths,
  applyInvoicePayment,
  buildLineItem,
  calculateAverageMonthlyIncome,
  calculateAverageMonthlySpending,
  calculateBudgetUtilization,
  calculateCarGoalProjection,
  calculateCashRunwayMonths,
  calculateDebtTotal,
  calculateForecast,
  calculateGoalProgress,
  calculateMonthlyIncome,
  calculateMonthlySpending,
  calculateNetCashflow,
  calculatePendingByCurrency,
  calculateProjectedEndOfMonth,
  calculateReceivables,
  calculateRollingWindow,
  calculateTotalBalance,
  calculateYearToDate,
  defaultInvoiceDueDate,
  expenseByCategory,
  formatInvoiceNumber,
  incomeByClient,
  incomeByProject,
  isOpenStatus,
  monthOf,
  receivablesAging,
  sumCents,
  toCents,
  type Account,
  type AuditEntry,
  type Budget,
  type CarGoal,
  type Client,
  type Debt,
  type Invoice,
  type PendingPayment,
  type RecurringRule,
  type Transaction,
} from '@finance/engine';
import type { WriteActionKey } from '@finance/validation';
import type { Transport } from '../transport.ts';
import {
  MOCK_AS_OF,
  MOCK_MONTH,
  mockAccounts,
  mockBudget,
  mockCarGoal,
  mockClients,
  mockDebts,
  mockInvoices,
  mockPending,
  mockRecurring,
  mockSettings,
  mockTransactions,
} from '../mock-fixtures.ts';

/**
 * Deterministic in-memory backend used ONLY when VITE_DATA_SOURCE=mock.
 * It implements the same gateway contract — including the derived reads and
 * real mutations — so mock mode exercises the entire client pipeline.
 */

// Keep mock mode responsive enough for UI profiling; network latency belongs
// to the gateway transport, not to the deterministic in-memory fixture.
const delay = (ms = 24) => new Promise((r) => setTimeout(r, ms));
const ok = (data: unknown) => ({ ok: true as const, data });
const entity = (value: unknown) => ({ ok: true as const, entity: value, replayed: false });
const fail = (code: string, message: string) => ({ ok: false as const, error: { code, message } });

/**
 * The fake Drive the mock resolves attachment metadata from. The browser sends
 * only a file id, so mock mode has to answer from a source of truth too.
 */
const MOCK_DRIVE_FILES: Record<string, { name: string; mimeType: string; size: number }> = {
  // Real Drive file ids are 25-44 characters; the mock uses the same shape so a
  // value that works here also passes the client's length check.
  '1MockReceipt0000000000000001': { name: 'receipt-2026-09-26.pdf', mimeType: 'application/pdf', size: 12_345 },
  '1MockReceipt0000000000000002': { name: 'fatura-mbushkjet.jpg', mimeType: 'image/jpeg', size: 240_112 },
  '1MockReceipt0000000000000003': { name: 'installer.exe', mimeType: 'application/x-msdownload', size: 4_000_000 },
  '1MockReceipt0000000000000004': { name: 'photo.pdf', mimeType: 'image/png', size: 1024 },
};
const ALLOWED_MOCK_RECEIPT_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
/** MIME → the extension the file name must carry, mirroring `libValidateAttachment_`. */
const MOCK_RECEIPT_EXTENSION: Record<string, string[]> = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
  'image/webp': ['webp'],
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

let counter = 0;
const nextId = (prefix: string): string => `${prefix}_mock_${Date.now().toString(36)}_${(counter += 1)}`;
const nowIso = () => new Date().toISOString();

/** Idempotency replay table — a repeated key returns the first result. */
const idempotency = new Map<string, unknown>();

export type MockStore = {
  transactions: Transaction[];
  accounts: Account[];
  pending: PendingPayment[];
  debts: Debt[];
  budget: Budget;
  carGoal: CarGoal;
  clients: Client[];
  invoices: Invoice[];
  recurring: RecurringRule[];
  settings: typeof mockSettings;
  audit: AuditEntry[];
};

const freshStore = (): MockStore => ({
  transactions: clone(mockTransactions),
  accounts: clone(mockAccounts),
  pending: clone(mockPending),
  debts: clone(mockDebts),
  budget: clone(mockBudget) as Budget,
  carGoal: clone(mockCarGoal),
  clients: clone(mockClients),
  invoices: clone(mockInvoices),
  recurring: clone(mockRecurring),
  settings: clone(mockSettings),
  audit: [],
});

const record = (store: MockStore, entry: Omit<AuditEntry, 'id' | 'at'>): void => {
  store.audit.unshift({ id: nextId('audit'), at: nowIso(), ...entry });
};

const sorted = (rows: Transaction[]): Transaction[] =>
  [...rows].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

export function createMockTransport(options: { store?: MockStore } = {}): Transport {
  const store = options.store ?? freshStore();

  const read = (segment: string, query: Record<string, string | number | undefined> = {}): unknown => {
    const q = (key: string): string => String(query[key] ?? '');

    switch (segment) {
      case 'dashboard': {
        const all = sorted(store.transactions);
        const totalBalance = calculateTotalBalance(store.accounts);
        const pendingByCurrency = calculatePendingByCurrency(store.pending);
        return ok({
          asOf: MOCK_AS_OF,
          month: MOCK_MONTH,
          totalBalance,
          monthlyIncome: { EUR: calculateMonthlyIncome(all, MOCK_MONTH, 'EUR'), USD: calculateMonthlyIncome(all, MOCK_MONTH, 'USD') },
          monthlySpending: { EUR: calculateMonthlySpending(all, MOCK_MONTH, 'EUR'), USD: calculateMonthlySpending(all, MOCK_MONTH, 'USD') },
          previousMonthSpending: { EUR: calculateMonthlySpending(all, '2026-08', 'EUR'), USD: calculateMonthlySpending(all, '2026-08', 'USD') },
          netCashflow: calculateNetCashflow(all, MOCK_MONTH),
          availableMoneyCents: Math.max(0, (totalBalance.EUR ?? 0) - store.budget.protectedReserveCents),
          pendingByCurrency,
          pendingClientCount: store.pending.filter((p) => isOpenStatus(p.status)).length,
          debtTotalCents: calculateDebtTotal(store.debts),
          debtActiveCount: store.debts.filter((d) => isOpenStatus(d.status)).length,
          carFund: store.carGoal,
          recentTransactions: all.slice(0, 8),
          analytics: {
            incomeYtdCents: 1456944,
            freelanceContractingYtdCents: 1406944,
            averageSixMonthIncomeCents: 174098,
            businessIncomeMonthEurCents: 85000,
            monthLabel: MOCK_MONTH,
          },
        });
      }

      case 'transactions': {
        const byId = q('id');
        if (byId) {
          const found = store.transactions.find((t) => t.id === byId);
          return found ? ok({ items: [found], total: 1, page: 1, pageSize: 1, facets: emptyFacets() }) : fail('not_found', 'Transaction not found.');
        }
        const page = Number(query.page ?? 1);
        const pageSize = Number(query.pageSize ?? 50);
        const all = sorted(store.transactions);
        let rows = all;
        const search = q('search').toLowerCase();
        if (q('month')) rows = rows.filter((t) => monthOf(t.date) === q('month'));
        if (q('startDate')) rows = rows.filter((t) => t.date >= q('startDate'));
        if (q('endDate')) rows = rows.filter((t) => t.date <= q('endDate'));
        if (q('account')) rows = rows.filter((t) => t.account === q('account'));
        if (q('category')) rows = rows.filter((t) => t.category === q('category'));
        if (q('type')) rows = rows.filter((t) => t.type === q('type'));
        if (q('scope')) rows = rows.filter((t) => t.scope === q('scope'));
        if (search) rows = rows.filter((t) => `${t.description} ${t.account} ${t.category} ${t.note ?? ''} ${t.client ?? ''} ${t.project ?? ''}`.toLowerCase().includes(search));
        return ok({
          items: rows.slice((page - 1) * pageSize, page * pageSize),
          total: rows.length,
          page,
          pageSize,
          facets: {
            accounts: unique(all.map((t) => t.account)),
            categories: unique(all.map((t) => t.category)),
            types: unique(all.map((t) => t.type)),
            months: unique(all.map((t) => monthOf(t.date))).sort().reverse(),
          },
        });
      }

      case 'accounts':
        return ok({ items: store.accounts });
      case 'pending':
        return ok({ items: store.pending });
      case 'debts':
        return ok({ items: store.debts });
      case 'budget':
        return ok(store.budget);
      case 'car-goal':
        return ok(store.carGoal);
      case 'clients':
        return ok({ items: store.clients });
      case 'recurring':
        return ok({ items: store.recurring });
      case 'settings':
        return ok(store.settings);
      case 'invoices': {
        const byId = q('id');
        if (byId) {
          const found = store.invoices.find((i) => i.id === byId);
          return found ? ok(invoicePage([found], 1, 1)) : fail('not_found', 'Invoice not found.');
        }
        const page = Number(query.page ?? 1);
        const pageSize = Number(query.pageSize ?? 50);
        let rows = [...store.invoices];
        if (q('status')) rows = rows.filter((i) => i.status === q('status'));
        if (q('clientId')) rows = rows.filter((i) => i.clientId === q('clientId'));
        if (q('search')) {
          const needle = q('search').toLowerCase();
          rows = rows.filter((i) => `${i.invoiceNumber} ${i.clientName} ${i.clientCompany ?? ''}`.toLowerCase().includes(needle));
        }
        rows.sort((a, b) => b.issueDate.localeCompare(a.issueDate));
        return ok(invoicePage(rows.slice((page - 1) * pageSize, page * pageSize), rows.length, page, pageSize));
      }
      case 'audit': {
        const limit = Number(query.limit ?? 50);
        // Same filters as the real Apps Script read, so a detail panel that
        // works against the mock behaves identically against the workbook.
        const entityId = q('entityId');
        const entityType = q('entityType');
        const rows = entityId || entityType
          ? store.audit.filter(
              (entry) =>
                (!entityId || entry.entityId === entityId) && (!entityType || entry.entityType === entityType),
            )
          : store.audit;
        return ok({ items: rows.slice(0, limit), total: rows.length });
      }
      case 'overview': {
        const totalBalance = calculateTotalBalance(store.accounts);
        const utilization = calculateBudgetUtilization(store.budget);
        return ok({
          asOf: MOCK_AS_OF,
          month: MOCK_MONTH,
          balances: { EUR: totalBalance.EUR, USD: totalBalance.USD },
          availableMoneyCents: Math.max(0, (totalBalance.EUR ?? 0) - store.budget.protectedReserveCents),
          monthlyIncomeCents: calculateMonthlyIncome(store.transactions, MOCK_MONTH, 'EUR'),
          monthlySpendingCents: calculateMonthlySpending(store.transactions, MOCK_MONTH, 'EUR'),
          monthlyNetCents: (calculateMonthlyIncome(store.transactions, MOCK_MONTH, 'EUR') - calculateMonthlySpending(store.transactions, MOCK_MONTH, 'EUR')),
          pendingReceivables: calculatePendingByCurrency(store.pending),
          pendingClientCount: store.pending.filter((p) => isOpenStatus(p.status)).length,
          debtRemainingCents: calculateDebtTotal(store.debts),
          carGoal: store.carGoal,
          budgetHealth: {
            limitCents: utilization.total.limitCents,
            spentCents: utilization.total.spentCents,
            utilizationPercent: utilization.total.utilizationPercent,
            overBudget: utilization.total.overBudget,
          },
          writeCapability: { enabled: true },
        });
      }
      case 'analytics-live': {
        const currency = (q('currency') === 'USD' ? 'USD' : 'EUR') as 'EUR' | 'USD';
        const ytd = calculateYearToDate(store.transactions, '2026', currency);
        const forecast30 = calculateForecast(
          { asOf: MOCK_AS_OF, startingBalanceCents: calculateTotalBalance(store.accounts)[currency] ?? 0, currency, transactions: store.transactions, pending: store.pending, invoices: store.invoices, recurring: store.recurring, budget: store.budget },
          [30],
        )[0];
        const avgSpend = calculateAverageMonthlySpending(store.transactions, MOCK_MONTH, 3, currency);
        const carGoalProjection = calculateCarGoalProjection(store.carGoal.currentCents, store.carGoal.targetCents, store.carGoal.minimumMonthlyCents, avgSpend, MOCK_MONTH);
        return ok({
          asOf: MOCK_AS_OF,
          month: MOCK_MONTH,
          currency,
          ytd,
          rolling: [30, 90, 180].map((days) => calculateRollingWindow(store.transactions, MOCK_AS_OF, days, currency)),
          averages: {
            monthlyIncomeCents: calculateAverageMonthlyIncome(store.transactions, MOCK_MONTH, 3, currency),
            monthlySpendingCents: avgSpend,
            periods: 3,
          },
          receivables: calculateReceivables(store.pending, MOCK_AS_OF, currency),
          receivablesAging: receivablesAging(store.pending, MOCK_AS_OF, currency),
          totalDebtRemainingCents: calculateDebtTotal(store.debts),
          activeDebtCount: store.debts.filter((d) => isOpenStatus(d.status)).length,
          budget: calculateBudgetUtilization(store.budget),
          cashRunwayMonths: calculateCashRunwayMonths(totalAvailable(), avgSpend),
          projectedEndOfMonthCents: calculateProjectedEndOfMonth(totalAvailable(), MOCK_MONTH, MOCK_AS_OF, forecast30),
          carGoal: carGoalProjection,
          incomeByClient: incomeByClient(store.transactions, currency),
          incomeByProject: incomeByProject(store.transactions, currency),
          expenseByCategory: expenseByCategory(store.transactions, currency),
        });
      }
      case 'forecast': {
        const currency = (q('currency') === 'USD' ? 'USD' : 'EUR') as 'EUR' | 'USD';
        return ok({
          asOf: MOCK_AS_OF,
          currency,
          startingBalanceCents: calculateTotalBalance(store.accounts)[currency] ?? 0,
          horizons: calculateForecast({
            asOf: MOCK_AS_OF,
            startingBalanceCents: calculateTotalBalance(store.accounts)[currency] ?? 0,
            currency,
            transactions: store.transactions,
            pending: store.pending,
            invoices: store.invoices,
            recurring: store.recurring,
            budget: store.budget,
          }),
        });
      }
      case 'search': {
        const needle = q('q').toLowerCase().trim();
        const limit = Math.min(50, Number(query.limit ?? 20));
        if (!needle) return ok({ query: '', total: 0, truncated: false, groups: [] });
        const matches = <T>(rows: T[], fields: (row: T) => string[]) =>
          rows.filter((row) => fields(row).join(' ').toLowerCase().includes(needle));
        const groups: { kind: string; items: unknown[] }[] = [];
        const tx = matches(store.transactions, (t) => [t.description, t.account, t.category, t.note ?? '', t.client ?? '']).slice(0, limit);
        if (tx.length) groups.push({ kind: 'transaction', items: tx.map((t) => ({ kind: 'transaction', id: t.id, title: t.description, subtitle: `${t.account} · ${t.category}`, amountCents: toCents(t.amount), currency: t.currency, date: t.date })) });
        const inv = matches(store.invoices, (i) => [i.invoiceNumber, i.clientName, i.clientCompany ?? '']).slice(0, limit);
        if (inv.length) groups.push({ kind: 'invoice', items: inv.map((i) => ({ kind: 'invoice', id: i.id, title: i.invoiceNumber, subtitle: i.clientName, amountCents: i.remainingCents, currency: i.currency, date: i.issueDate })) });
        const pend = matches(store.pending, (p) => [p.client, p.note ?? '']).slice(0, limit);
        if (pend.length) groups.push({ kind: 'pending', items: pend.map((p) => ({ kind: 'pending', id: p.id, title: p.client, subtitle: p.note, amountCents: p.amountCents, currency: p.currency, date: p.addedAt })) });
        const debts = matches(store.debts, (d) => [d.creditor, d.type, d.note ?? '']).slice(0, limit);
        if (debts.length) groups.push({ kind: 'debt', items: debts.map((d) => ({ kind: 'debt', id: d.id, title: d.creditor, subtitle: d.type, amountCents: d.remainingAmountCents, currency: 'EUR' as const })) });
        const clients = matches(store.clients, (c) => [c.name, c.company ?? '', c.email ?? '']).slice(0, limit);
        if (clients.length) groups.push({ kind: 'client', items: clients.map((c) => ({ kind: 'client', id: c.id, title: c.name, subtitle: c.company })) });
        const total = groups.reduce((sum, g) => sum + g.items.length, 0);
        return ok({ query: needle, total, truncated: total >= limit, groups });
      }
      case 'integrations/mcp/status':
        // Representative dev-mode catalog so the AI & MCP screen renders without
        // a server. The gateway route derives the real payload from the tool and
        // resource registries.
        return ok({
          configured: false,
          endpoint: '/mcp',
          transports: ['streamable-http', 'stdio'],
          protocolVersion: '2025-06-18',
          environment: 'development',
          toolCount: 2,
          resourceCount: 1,
          registeredClientCount: 0,
          scopes: [
            { id: 'finance.read', readOnlyTools: 1, writeTools: 0, destructiveTools: 0 },
            { id: 'finance.write', readOnlyTools: 0, writeTools: 1, destructiveTools: 1 },
            { id: 'finance.invoices', readOnlyTools: 0, writeTools: 0, destructiveTools: 0 },
            { id: 'finance.admin', readOnlyTools: 0, writeTools: 0, destructiveTools: 0 },
          ],
          clients: [],
          tools: [
            { name: 'finance_get_overview', title: 'Finance overview', description: 'Balances and month summary in integer cents.', scope: 'finance.read', readOnly: true, destructive: false },
            { name: 'finance_void_transaction', title: 'Void a transaction', description: 'Void a transaction; the row is retained as void.', scope: 'finance.write', readOnly: false, destructive: true },
          ],
          resources: [
            { uri: 'finance://summary', name: 'Finance summary', description: 'Balances, income/spending and budget health.', mimeType: 'application/json' },
          ],
        });
      case 'health':
        return ok({
          writesEnabled: true,
          authConfigured: true,
          financeConfigured: true,
          ownerEmail: store.settings.ownerEmail,
          appSheets: [
            { name: 'Finance Tx v1', exists: true, managed: true },
            { name: 'Finance Pending v1', exists: true, managed: true },
            { name: 'Finance Debt v1', exists: true, managed: true },
            { name: 'Faturat v1', exists: true, managed: true },
            { name: 'Fatura Artikuj v1', exists: true, managed: true },
            { name: 'Klientët v1', exists: true, managed: true },
            { name: 'Finance Audit v1', exists: true, managed: true },
            { name: 'Finance Settings v1', exists: true, managed: true },
            { name: 'Finance Idempotency v1', exists: true, managed: true },
          ],
        });
      default:
        return fail('not_found', `Unsupported mock read: ${segment}`);
    }
  };

  const totalAvailable = (): number => Math.max(0, (calculateTotalBalance(store.accounts).EUR ?? 0) - store.budget.protectedReserveCents);

  const write = (action: WriteActionKey, body: Record<string, unknown>): unknown => {
    const key = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : '';
    if (key && idempotency.has(key)) return { ok: true as const, entity: idempotency.get(key), replayed: true };
    const result = applyWrite(action, body);
    if (result.ok && key) idempotency.set(key, result.entity);
    return result;
  };

  const applyWrite = (action: WriteActionKey, body: Record<string, unknown>): { ok: true; entity: unknown } | { ok: false; error: { code: string; message: string } } => {
    const id = String(body.id ?? '');
    const actor = 'mock-owner';
    const findTx = () => store.transactions.find((t) => t.id === id);
    const findPending = () => store.pending.find((p) => p.id === id);
    const findDebt = () => store.debts.find((d) => d.id === id);
    const findInvoice = () => store.invoices.find((i) => i.id === id);

    const conflict = (entityVersion: number | undefined): { ok: false; error: { code: string; message: string } } | null => {
      const expected = body.expectedSyncVersion;
      if (typeof expected !== 'number' || entityVersion === undefined) return null;
      return entityVersion === expected ? null : { ok: false, error: { code: 'version_conflict', message: 'This record has changed since it was loaded.' } };
    };

    switch (action) {
      case 'transactions:create': {
        const tx: Transaction = {
          id: nextId('tx'),
          date: String(body.date),
          account: String(body.account),
          description: String(body.description),
          amount: Number(body.amountCents) / 100,
          currency: body.currency as Transaction['currency'],
          type: body.type as Transaction['type'],
          category: String(body.category),
          scope: (body.scope ?? 'personal') as Transaction['scope'],
          verified: true,
          note: body.note ? String(body.note) : undefined,
          destinationAccount: body.destinationAccount ? String(body.destinationAccount) : undefined,
          destinationAmount: body.destinationAmountCents ? Number(body.destinationAmountCents) / 100 : undefined,
          destinationCurrency: body.destinationCurrency as Transaction['currency'],
          appliedRate: body.appliedRate as number,
          client: body.client ? String(body.client) : undefined,
          project: body.project ? String(body.project) : undefined,
          status: 'active',
          syncVersion: 1,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          source: 'web',
          createdBy: actor,
          updatedBy: actor,
        };
        store.transactions.push(tx);
        record(store, { entityType: 'transaction', entityId: tx.id, action: 'create', actor, source: 'web', newSyncVersion: 1, idempotencyKey: body.idempotencyKey as string });
        return { ok: true, entity: tx };
      }
      case 'transactions:update': {
        const existing = findTx();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Transaction not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (existing.status && existing.status !== 'active') return { ok: false, error: { code: 'validation_failed', message: 'A voided transaction cannot be edited.' } };
        const next: Transaction = {
          ...existing,
          ...(body.amountCents !== undefined ? { amount: Number(body.amountCents) / 100 } : {}),
          ...(body.date !== undefined ? { date: String(body.date) } : {}),
          ...(body.description !== undefined ? { description: String(body.description) } : {}),
          ...(body.account !== undefined ? { account: String(body.account) } : {}),
          ...(body.category !== undefined ? { category: String(body.category) } : {}),
          ...(body.scope !== undefined ? { scope: body.scope as Transaction['scope'] } : {}),
          ...(body.note !== undefined ? { note: String(body.note) } : {}),
          ...(body.client !== undefined ? { client: String(body.client) } : {}),
          ...(body.project !== undefined ? { project: String(body.project) } : {}),
          syncVersion: (existing.syncVersion ?? 1) + 1,
          updatedAt: nowIso(),
          updatedBy: actor,
        };
        Object.assign(existing, next);
        record(store, { entityType: 'transaction', entityId: id, action: 'update', actor, source: 'web', previousSyncVersion: existing.syncVersion, newSyncVersion: next.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'transactions:void': {
        const existing = findTx();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Transaction not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (existing.status === 'void') return { ok: true, entity: existing };
        existing.status = 'void';
        existing.note = body.reason ? `${existing.note ?? ''} · voided: ${String(body.reason)}`.trim() : existing.note;
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        existing.updatedBy = actor;
        record(store, { entityType: 'transaction', entityId: id, action: 'void', actor, source: 'web', newSyncVersion: existing.syncVersion, summary: body.reason ? String(body.reason).slice(0, 120) : undefined });
        return { ok: true, entity: existing };
      }
      case 'transactions:attach':
      case 'transactions:detach': {
        const existing = findTx();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Transaction not found.' } };
        // The same optimistic-concurrency rule Apps Script applies, so a stale
        // attach is refused in mock mode too rather than only in production.
        const versionConflict = conflict(existing.syncVersion);
        if (versionConflict) return versionConflict;
        if (action === 'transactions:attach') {
          // Metadata is resolved from the fake Drive, exactly as Apps Script
          // resolves it from the real one. The request carries only the id.
          const file = MOCK_DRIVE_FILES[String(body.fileId)];
          if (!file) {
            return { ok: false, error: { code: 'not_found', message: 'That Drive file does not exist or is not shared with this Apps Script project.' } };
          }
          if (!ALLOWED_MOCK_RECEIPT_TYPES.includes(file.mimeType)) {
            return { ok: false, error: { code: 'unsupported_file_type', message: 'Only PDF, JPEG, PNG and WebP receipts up to 25 MB can be attached.' } };
          }
          if (file.size > 25 * 1024 * 1024) {
            return { ok: false, error: { code: 'upload_too_large', message: 'That file is larger than the 25 MB attachment limit.' } };
          }
          // The extension must agree with the type, exactly as Apps Script checks
          // it. Mock mode must never accept something production would reject.
          const extension = file.name.toLowerCase().split('.').pop() ?? '';
          if (!MOCK_RECEIPT_EXTENSION[file.mimeType]?.includes(extension)) {
            return { ok: false, error: { code: 'unsupported_file_type', message: 'Only PDF, JPEG, PNG and WebP receipts up to 25 MB can be attached.' } };
          }
          existing.attachment = { fileId: String(body.fileId), fileName: file.name, mimeType: file.mimeType, size: file.size, createdAt: nowIso() };
        } else {
          existing.attachment = undefined;
        }
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'transaction', entityId: id, action: action === 'transactions:attach' ? 'attach_receipt' : 'detach_receipt', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'pending:create': {
        const pending: PendingPayment = {
          id: nextId('pending'),
          client: String(body.client),
          amountCents: Number(body.amountCents),
          currency: (body.currency ?? 'EUR') as PendingPayment['currency'],
          status: 'open',
          addedAt: String(body.addedAt),
          note: body.note ? String(body.note) : undefined,
          dueDate: body.dueDate ? String(body.dueDate) : undefined,
          priority: String(body.priority ?? 'normal'),
          account: body.account ? String(body.account) : undefined,
          clientId: body.clientId ? String(body.clientId) : undefined,
          project: body.project ? String(body.project) : undefined,
          daysWaiting: 0,
          syncVersion: 1,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          source: 'web',
          createdBy: actor,
          updatedBy: actor,
        };
        store.pending.push(pending);
        record(store, { entityType: 'pending', entityId: pending.id, action: 'create', actor, source: 'web', newSyncVersion: 1 });
        return { ok: true, entity: pending };
      }
      case 'pending:update': {
        const existing = findPending();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Pending payment not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (body.client !== undefined) existing.client = String(body.client);
        if (body.amountCents !== undefined) existing.amountCents = Number(body.amountCents);
        if (body.dueDate !== undefined) existing.dueDate = String(body.dueDate);
        if (body.note !== undefined) existing.note = String(body.note);
        if (body.priority !== undefined) existing.priority = String(body.priority);
        if (body.project !== undefined) existing.project = String(body.project);
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'pending', entityId: id, action: 'update', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'pending:mark-paid': {
        const existing = findPending();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Pending payment not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (existing.status === 'paid') {
          // Idempotent replay: never create a second linked transaction.
          return { ok: true, entity: { entity: existing, transaction: existing.linkedTransactionId ? findTx() ?? null : null } };
        }
        const paidOn = String(body.paidOn ?? MOCK_AS_OF);
        existing.status = 'paid';
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        let transaction: Transaction | null = null;
        if (body.createTransaction !== false) {
          transaction = {
            id: nextId('tx'),
            date: paidOn,
            account: String(body.account ?? existing.account ?? 'Cash'),
            description: `${existing.client} · payment received`,
            amount: (body.amountCents !== undefined ? Number(body.amountCents) : existing.amountCents) / 100,
            currency: existing.currency,
            type: 'income',
            category: 'Freelance / Client',
            scope: 'business',
            verified: true,
            client: existing.client,
            project: existing.project,
            status: 'active',
            syncVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            source: 'web',
            createdBy: actor,
          };
          store.transactions.push(transaction);
          existing.linkedTransactionId = transaction.id;
        }
        record(store, { entityType: 'pending', entityId: id, action: 'mark_paid', actor, source: 'web', newSyncVersion: existing.syncVersion, summary: transaction ? 'linked income transaction created' : 'no transaction created' });
        return { ok: true, entity: { entity: existing, transaction } };
      }
      case 'pending:cancel': {
        const existing = findPending();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Pending payment not found.' } };
        existing.status = 'cancelled';
        existing.note = body.reason ? `${existing.note ?? ''} · cancelled: ${String(body.reason)}`.trim() : existing.note;
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'pending', entityId: id, action: 'cancel', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'debts:create': {
        const debt: Debt = {
          id: nextId('debt'),
          creditor: String(body.creditor),
          type: String(body.type ?? 'personal'),
          originalAmountCents: Number(body.originalAmountCents),
          remainingAmountCents: Number(body.originalAmountCents),
          interestRate: Number(body.interestRate ?? 0),
          minimumPaymentCents: Number(body.minimumPaymentCents ?? 0),
          dueDate: body.dueDate ? String(body.dueDate) : undefined,
          status: 'active',
          percentagePaid: 0,
          priority: String(body.priority ?? 'normal'),
          note: body.note ? String(body.note) : undefined,
          payments: [],
          syncVersion: 1,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          source: 'web',
          createdBy: actor,
        };
        store.debts.push(debt);
        record(store, { entityType: 'debt', entityId: debt.id, action: 'create', actor, source: 'web', newSyncVersion: 1 });
        return { ok: true, entity: debt };
      }
      case 'debts:update': {
        const existing = findDebt();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Debt not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (body.creditor !== undefined) existing.creditor = String(body.creditor);
        if (body.type !== undefined) existing.type = String(body.type);
        if (body.interestRate !== undefined) existing.interestRate = Number(body.interestRate);
        if (body.minimumPaymentCents !== undefined) existing.minimumPaymentCents = Number(body.minimumPaymentCents);
        if (body.dueDate !== undefined) existing.dueDate = String(body.dueDate);
        if (body.priority !== undefined) existing.priority = String(body.priority);
        if (body.note !== undefined) existing.note = String(body.note);
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'debt', entityId: id, action: 'update', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'debts:payment': {
        const existing = findDebt();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Debt not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        const amountCents = Number(body.amountCents);
        if (amountCents > existing.remainingAmountCents) {
          return { ok: false, error: { code: 'validation_failed', message: 'The payment exceeds the remaining debt.' } };
        }
        const paidOn = String(body.paidOn ?? MOCK_AS_OF);
        existing.payments = [...(existing.payments ?? []), { id: nextId('debtpay'), amountCents, paidOn, note: body.note ? String(body.note) : undefined }];
        existing.remainingAmountCents = Math.max(0, existing.remainingAmountCents - amountCents);
        existing.percentagePaid = existing.originalAmountCents > 0 ? Math.min(100, ((existing.originalAmountCents - existing.remainingAmountCents) / existing.originalAmountCents) * 100) : 0;
        if (existing.remainingAmountCents === 0) existing.status = 'closed';
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        let transaction: Transaction | null = null;
        if (body.createTransaction === true) {
          transaction = {
            id: nextId('tx'),
            date: paidOn,
            account: String(body.account ?? 'Cash'),
            description: `${existing.creditor} · debt payment`,
            amount: amountCents / 100,
            currency: 'EUR',
            type: 'expense',
            category: 'Other',
            scope: 'personal',
            verified: true,
            status: 'active',
            syncVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            source: 'web',
            createdBy: actor,
          };
          store.transactions.push(transaction);
          const payment = existing.payments[existing.payments.length - 1];
          if (payment) payment.linkedTransactionId = transaction.id;
        }
        record(store, { entityType: 'debt', entityId: id, action: 'payment', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: { entity: existing, transaction } };
      }
      case 'debts:close': {
        const existing = findDebt();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Debt not found.' } };
        if (existing.remainingAmountCents > 0) {
          return { ok: false, error: { code: 'validation_failed', message: 'Record the final payment before closing this debt.' } };
        }
        existing.status = 'closed';
        existing.syncVersion = (existing.syncVersion ?? 1) + 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'debt', entityId: id, action: 'close', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'budget:update': {
        if (body.categoryLimits && typeof body.categoryLimits === 'object') {
          const limits = body.categoryLimits as Record<string, number>;
          for (const [name, limitCents] of Object.entries(limits)) {
            const category = store.budget.categories.find((c) => c.name === name);
            if (!category) return { ok: false, error: { code: 'not_found', message: `Unknown budget category: ${name}` } };
            category.limitCents = limitCents;
          }
        }
        if (body.protectedReserveCents !== undefined) store.budget.protectedReserveCents = Number(body.protectedReserveCents);
        store.budget.syncVersion = (store.budget.syncVersion ?? 1) + 1;
        store.budget.updatedAt = nowIso();
        store.budget.updatedBy = actor;
        record(store, { entityType: 'budget', entityId: store.budget.month, action: 'update', actor, source: 'web', newSyncVersion: store.budget.syncVersion });
        return { ok: true, entity: store.budget };
      }
      case 'car-goal:update': {
        if (body.targetCents !== undefined) store.carGoal.targetCents = Number(body.targetCents);
        if (body.minimumMonthlyCents !== undefined) store.carGoal.minimumMonthlyCents = Number(body.minimumMonthlyCents);
        store.carGoal.projectedDate = calculateCarGoalProjection(store.carGoal.currentCents, store.carGoal.targetCents, store.carGoal.minimumMonthlyCents, 0, MOCK_MONTH).estimatedMonth ?? undefined;
        record(store, { entityType: 'carGoal', entityId: 'car-goal', action: 'update', actor, source: 'web' });
        return { ok: true, entity: store.carGoal };
      }
      case 'clients:create': {
        const client: Client = {
          id: nextId('client'),
          name: String(body.name),
          company: body.company ? String(body.company) : undefined,
          email: body.email ? String(body.email) : undefined,
          phone: body.phone ? String(body.phone) : undefined,
          country: body.country ? String(body.country) : undefined,
          address: body.address ? String(body.address) : undefined,
          notes: body.notes ? String(body.notes) : undefined,
          defaultCurrency: (body.defaultCurrency ?? 'EUR') as Client['defaultCurrency'],
          createdAt: nowIso(),
          updatedAt: nowIso(),
          syncVersion: 1,
        };
        store.clients.push(client);
        record(store, { entityType: 'client', entityId: client.id, action: 'create', actor, source: 'web', newSyncVersion: 1 });
        return { ok: true, entity: client };
      }
      case 'clients:update': {
        const existing = store.clients.find((c) => c.id === id);
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Client not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        for (const field of ['name', 'company', 'email', 'phone', 'country', 'address', 'notes', 'defaultCurrency'] as const) {
          if (body[field] !== undefined) (existing as Record<string, unknown>)[field] = body[field];
        }
        existing.syncVersion += 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'client', entityId: id, action: 'update', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'invoices:create': {
        const items = (body.lineItems as Record<string, unknown>[]).map((item, index) =>
          buildLineItem({ description: String(item.description), quantityMilli: Number(item.quantityMilli), unitPriceCents: Number(item.unitPriceCents), taxRateBasisPoints: Number(item.taxRateBasisPoints ?? 0) }, index),
        );
        const totals = invoiceTotalsFrom(items, Number(body.discountCents ?? 0));
        const issueDate = String(body.issueDate ?? MOCK_AS_OF);
        const sequence = store.settings.invoiceNextNumber;
        const invoice: Invoice = {
          id: nextId('inv'),
          invoiceNumber: formatInvoiceNumber(store.settings.invoicePrefix, sequence),
          status: (body.status === 'sent' ? 'sent' : 'draft') as Invoice['status'],
          clientId: body.clientId ? String(body.clientId) : nextId('client'),
          clientName: String(body.clientName),
          clientEmail: body.clientEmail ? String(body.clientEmail) : undefined,
          clientCompany: body.clientCompany ? String(body.clientCompany) : undefined,
          clientAddress: body.clientAddress ? String(body.clientAddress) : undefined,
          currency: (body.currency ?? 'EUR') as Invoice['currency'],
          issueDate,
          dueDate: String(body.dueDate ?? defaultInvoiceDueDate(issueDate, store.settings.defaultInvoiceDueDays)),
          lineItems: items,
          ...totals,
          amountPaidCents: 0,
          remainingCents: totals.totalCents,
          notes: body.notes ? String(body.notes) : undefined,
          paymentInstructions: body.paymentInstructions ? String(body.paymentInstructions) : undefined,
          createdAt: nowIso(),
          updatedAt: nowIso(),
          source: 'web',
          syncVersion: 1,
          createdBy: actor,
          updatedBy: actor,
          payments: [],
        };
        store.invoices.push(invoice);
        store.settings.invoiceNextNumber = sequence + 1;
        record(store, { entityType: 'invoice', entityId: invoice.id, action: 'create', actor, source: 'web', newSyncVersion: 1, summary: `${items.length} line items` });
        return { ok: true, entity: invoice };
      }
      case 'invoices:update': {
        const existing = findInvoice();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Invoice not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (existing.status === 'paid' || existing.status === 'cancelled') {
          return { ok: false, error: { code: 'validation_failed', message: `A ${existing.status} invoice cannot be edited.` } };
        }
        if (body.lineItems) {
          existing.lineItems = (body.lineItems as Record<string, unknown>[]).map((item, index) =>
            buildLineItem({ description: String(item.description), quantityMilli: Number(item.quantityMilli), unitPriceCents: Number(item.unitPriceCents), taxRateBasisPoints: Number(item.taxRateBasisPoints ?? 0) }, index),
          );
          Object.assign(existing, invoiceTotalsFrom(existing.lineItems, Number(body.discountCents ?? existing.discountCents)));
          existing.remainingCents = Math.max(0, existing.totalCents - existing.amountPaidCents);
        } else if (body.discountCents !== undefined) {
          Object.assign(existing, invoiceTotalsFrom(existing.lineItems, Number(body.discountCents)));
          existing.remainingCents = Math.max(0, existing.totalCents - existing.amountPaidCents);
        }
        if (body.issueDate !== undefined) existing.issueDate = String(body.issueDate);
        if (body.dueDate !== undefined) existing.dueDate = String(body.dueDate);
        if (body.notes !== undefined) existing.notes = String(body.notes);
        if (body.paymentInstructions !== undefined) existing.paymentInstructions = String(body.paymentInstructions);
        if (body.status !== undefined) existing.status = body.status as Invoice['status'];
        existing.syncVersion += 1;
        existing.updatedAt = nowIso();
        existing.updatedBy = actor;
        record(store, { entityType: 'invoice', entityId: id, action: 'update', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'invoices:payment': {
        const existing = findInvoice();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Invoice not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        if (existing.status === 'cancelled') return { ok: false, error: { code: 'validation_failed', message: 'A cancelled invoice cannot receive payments.' } };
        if (existing.status === 'draft') return { ok: false, error: { code: 'validation_failed', message: 'Send the invoice before recording a payment.' } };
        const amountCents = Number(body.amountCents);
        const payments = [...(existing.payments ?? []), { id: nextId('invpay'), amountCents, paidOn: String(body.paidOn ?? MOCK_AS_OF), method: body.method ? String(body.method) : undefined, note: body.note ? String(body.note) : undefined }];
        const totalAfter = payments.reduce((sum, p) => sum + p.amountCents, 0);
        if (totalAfter > existing.totalCents) return { ok: false, error: { code: 'validation_failed', message: 'The payment exceeds the invoice total.' } };
        const applied = applyInvoicePayment(existing, payments, MOCK_AS_OF);
        existing.payments = payments;
        existing.amountPaidCents = applied.amountPaidCents;
        existing.remainingCents = applied.remainingCents;
        existing.status = applied.status;
        existing.paidAt = applied.paidAt;
        existing.syncVersion += 1;
        existing.updatedAt = nowIso();
        let transaction: Transaction | null = null;
        const shouldCreate = body.createTransaction !== false && existing.status === 'paid' && !existing.linkedTransactionId;
        if (shouldCreate) {
          transaction = {
            id: nextId('tx'),
            date: payments[payments.length - 1].paidOn,
            account: String(body.account ?? 'Cash'),
            description: `${existing.invoiceNumber} · ${existing.clientName}`,
            amount: applied.amountPaidCents / 100,
            currency: existing.currency,
            type: 'income',
            category: 'Freelance / Client',
            scope: 'business',
            verified: true,
            client: existing.clientName,
            status: 'active',
            syncVersion: 1,
            createdAt: nowIso(),
            updatedAt: nowIso(),
            source: 'web',
            createdBy: actor,
          };
          store.transactions.push(transaction);
          existing.linkedTransactionId = transaction.id;
          payments[payments.length - 1].linkedTransactionId = transaction.id;
        }
        record(store, { entityType: 'invoice', entityId: id, action: 'payment', actor, source: 'web', newSyncVersion: existing.syncVersion, summary: shouldCreate ? 'invoice settled, income transaction created' : 'partial payment recorded' });
        return { ok: true, entity: { entity: existing, transaction } };
      }
      case 'invoices:cancel': {
        const existing = findInvoice();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Invoice not found.' } };
        if (existing.amountPaidCents > 0) return { ok: false, error: { code: 'validation_failed', message: 'An invoice with recorded payments cannot be cancelled.' } };
        existing.status = 'cancelled';
        existing.notes = body.reason ? `${existing.notes ?? ''} · cancelled: ${String(body.reason)}`.trim() : existing.notes;
        existing.syncVersion += 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'invoice', entityId: id, action: 'cancel', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'invoices:duplicate': {
        const existing = findInvoice();
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Invoice not found.' } };
        const sequence = store.settings.invoiceNextNumber;
        const issueDate = String(body.issueDate ?? MOCK_AS_OF);
        const copy: Invoice = {
          ...clone(existing),
          id: nextId('inv'),
          invoiceNumber: formatInvoiceNumber(store.settings.invoicePrefix, sequence),
          status: 'draft',
          issueDate,
          dueDate: String(body.dueDate ?? defaultInvoiceDueDate(issueDate, store.settings.defaultInvoiceDueDays)),
          amountPaidCents: 0,
          remainingCents: existing.totalCents,
          paidAt: undefined,
          linkedTransactionId: undefined,
          payments: [],
          createdAt: nowIso(),
          updatedAt: nowIso(),
          syncVersion: 1,
        };
        store.invoices.push(copy);
        store.settings.invoiceNextNumber = sequence + 1;
        record(store, { entityType: 'invoice', entityId: copy.id, action: 'duplicate', actor, source: 'web', newSyncVersion: 1 });
        return { ok: true, entity: copy };
      }
      case 'recurring:create': {
        const rule: RecurringRule = {
          id: nextId('rec'),
          name: String(body.name),
          amountCents: Number(body.amountCents),
          currency: (body.currency ?? 'EUR') as RecurringRule['currency'],
          frequency: body.frequency as RecurringRule['frequency'],
          category: String(body.category ?? 'Other'),
          account: String(body.account),
          scope: (body.scope ?? 'personal') as RecurringRule['scope'],
          nextDueDate: String(body.nextDueDate),
          active: body.active !== false,
          autoCreate: body.autoCreate === true,
          note: body.note ? String(body.note) : undefined,
          syncVersion: 1,
          createdAt: nowIso(),
          updatedAt: nowIso(),
        };
        store.recurring.push(rule);
        record(store, { entityType: 'recurring', entityId: rule.id, action: 'create', actor, source: 'web', newSyncVersion: 1 });
        return { ok: true, entity: rule };
      }
      case 'recurring:update': {
        const existing = store.recurring.find((r) => r.id === id);
        if (!existing) return { ok: false, error: { code: 'not_found', message: 'Recurring rule not found.' } };
        const conflictError = conflict(existing.syncVersion);
        if (conflictError) return conflictError;
        for (const field of ['name', 'amountCents', 'currency', 'frequency', 'category', 'account', 'scope', 'nextDueDate', 'active', 'autoCreate', 'note'] as const) {
          if (body[field] !== undefined) (existing as Record<string, unknown>)[field] = body[field];
        }
        existing.syncVersion += 1;
        existing.updatedAt = nowIso();
        record(store, { entityType: 'recurring', entityId: id, action: 'update', actor, source: 'web', newSyncVersion: existing.syncVersion });
        return { ok: true, entity: existing };
      }
      case 'settings:update': {
        for (const [key, value] of Object.entries(body)) {
          if (key === 'idempotencyKey' || key === 'expectedSyncVersion') continue;
          (store.settings as Record<string, unknown>)[key] = value;
        }
        store.settings.updatedAt = nowIso();
        store.settings.syncVersion = (store.settings.syncVersion ?? 1) + 1;
        record(store, { entityType: 'settings', entityId: 'settings', action: 'update', actor, source: 'web', newSyncVersion: store.settings.syncVersion });
        return { ok: true, entity: store.settings };
      }
      case 'workbook:setup':
        record(store, { entityType: 'workbook', entityId: 'setup', action: 'setup', actor, source: 'web' });
        return { ok: true, entity: { created: [], existing: ['Finance Tx v1', 'Finance Pending v1', 'Finance Debt v1', 'Faturat v1', 'Fatura Artikuj v1', 'Klientët v1', 'Finance Audit v1', 'Finance Settings v1', 'Finance Idempotency v1'] } };
      default:
        return { ok: false, error: { code: 'invalid_action', message: `Unsupported mock write: ${String(action)}` } };
    }
  };

  return {
    baseUrl: 'mock://',
    async read(segment, query = {}) {
      await delay();
      return read(segment, query);
    },
    async write(action, body) {
      await delay();
      return write(action, body);
    },
  };
}

/* ─────────────────────────── helpers ─────────────────────────── */

const unique = (values: string[]): string[] => [...new Set(values.filter(Boolean))].sort();

const emptyFacets = () => ({ accounts: [], categories: [], types: [], months: [] });

const invoiceTotalsFrom = (items: Invoice['lineItems'], discountCents: number) => {
  const subtotalCents = sumCents(items.map((i) => i.lineTotalCents));
  const taxCents = sumCents(items.map((i) => Math.round((i.lineTotalCents * i.taxRateBasisPoints) / 10_000)));
  const discount = Math.max(0, Math.min(subtotalCents + taxCents, Math.round(discountCents)));
  return { subtotalCents, taxCents, discountCents: discount, totalCents: subtotalCents + taxCents - discount };
};

const invoicePage = (items: Invoice[], total: number, page = 1, pageSize = 50) => ({
  items,
  total,
  page,
  pageSize,
  totals: {
    billedCents: sumCents(items.map((i) => i.totalCents)),
    paidCents: sumCents(items.map((i) => i.amountPaidCents)),
    outstandingCents: sumCents(items.map((i) => i.remainingCents)),
  },
});

export { calculateGoalProgress, addMonths, ok, entity, fail };
