import {
  READ_ACTIONS,
  WRITE_INVALIDATES,
  WRITE_REQUEST_SCHEMAS,
  AnalyticsSchema,
  BudgetSchema,
  CarGoalSchema,
  DashboardSchema,
  ForecastSchema,
  McpStatusSchema,
  OverviewSchema,
  SearchResultSchema,
  ServiceHealthSchema,
  type WriteActionKey,
} from '@finance/validation';
import {
  calculateBudgetUtilization,
  calculateCarGoalProjection,
  calculateCashRunwayMonths,
  calculateDebtTotal,
  calculateForecast,
  calculateProjectedEndOfMonth,
  calculateReceivables,
  calculateRollingWindow,
  calculateYearToDate,
  calculateAverageMonthlyIncome,
  calculateAverageMonthlySpending,
  expenseByCategory,
  incomeByClient,
  incomeByProject,
  isOpenStatus,
  receivablesAging,
  toCents,
  type Client,
  type Debt,
  type Invoice,
  type PendingPayment,
  type RecurringRule,
  type Transaction,
} from '@finance/engine';
import { authConfigured, financeConfigured, loadConfig, validateProductionConfig, writeBlockReason, type GatewayConfig } from './config.ts';
import { callRead, callWrite } from './apps-script.ts';
import { cacheKey, sharedCache, type KeyValueCache } from './memory-cache.ts';
import { anonymousRateLimiter, createRateLimiter, sharedRateLimiter, type RateLimiter } from './rate-limit.ts';
import { jsonLogger, routeOf, type Logger } from './logger.ts';
import { createSessionToken, parseCookie, sessionCookie, SESSION_COOKIE, SESSION_TTL_SECONDS, verifySessionToken } from './session.ts';
import { verifyGoogleIdToken } from './google.ts';
import { GatewayError, gatewayError, type GatewayRequest, type GatewayResponse } from './types.ts';

/**
 * The gateway. One pure function; the Vercel catch-all functions, the Vite dev
 * middleware and the MCP server all call this, so there is exactly ONE finance
 * implementation in the system.
 *
 *   Web / Mobile / MCP
 *        ↓ httpOnly session cookie, or a scoped MCP bearer token
 *   api/_lib/handler.ts      ← you are here: auth, validate, cache, rate limit
 *        ↓ server-only Apps Script POST
 *   Code.gs + Lib.gs         ← LockService, idempotency, audit
 *        ↓
 *   Google Sheet
 */

/* ─────────────────────────── types ─────────────────────────── */

type Deps = {
  config?: GatewayConfig;
  fetchAppsScript?: typeof fetch;
  verifyIdToken?: typeof verifyGoogleIdToken;
  now?: () => number;
  cache?: KeyValueCache;
  rateLimiter?: RateLimiter;
  logger?: Logger;
  newRequestId?: () => string;
  /** App-managed sheet names, for the health endpoint. */
  appSheets?: string[];
};

type Identity = {
  kind: 'owner' | 'mcp' | 'dev' | 'anonymous';
  email?: string;
  sub?: string;
  scopes: string[];
  actor: string;
};

const ALL_SCOPES = ['finance.read', 'finance.write', 'finance.invoices', 'finance.admin'];

/* ─────────────────────────── responses ─────────────────────────── */

const json = (status: number, body: unknown, headers?: Record<string, string>): GatewayResponse => ({ status, body, headers });

/* ─────────────────────────── identity ─────────────────────────── */

function requestOrigin(req: GatewayRequest): string {
  const forwardedProto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  return `${forwardedProto.split(',')[0]}://${host}`;
}

/** Same-origin guard for cookie-authenticated state changes. */
function assertSameOrigin(req: GatewayRequest): void {
  const origin = req.headers.origin;
  // A request with no Origin is not a browser cross-site request (curl, the
  // MCP client, native apps), so it is not subject to the CSRF check.
  if (origin && origin !== requestOrigin(req)) {
    throw gatewayError(403, 'forbidden', 'Cross-origin state change is not allowed.');
  }
  const fetchSite = req.headers['sec-fetch-site'];
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    throw gatewayError(403, 'forbidden', 'Cross-origin state change is not allowed.');
  }
}

function clientIp(req: GatewayRequest): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return String(forwarded).split(',')[0].trim();
  return req.headers['x-real-ip'] || 'unknown';
}

type NodeCrypto = typeof import('node:crypto');

let cryptoPromise: Promise<NodeCrypto> | null = null;

/** `node:crypto` is imported lazily so this module stays importable anywhere. */
async function loadCrypto(): Promise<NodeCrypto> {
  if (!cryptoPromise) cryptoPromise = import('node:crypto');
  return cryptoPromise;
}

/**
 * Constant-time secret compare.
 *
 * Both sides are hashed first so the compare is always over equal-length
 * digests: `timingSafeEqual` throws on a length mismatch, and that throw would
 * leak the length of the expected secret.
 */
function secretEquals(candidate: string, expected: string, crypto: NodeCrypto): boolean {
  const left = crypto.createHash('sha256').update(candidate, 'utf8').digest();
  const right = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(left, right);
}

/** Bearer token for a remote MCP client, verified against the hashed registry. */
async function mcpIdentity(req: GatewayRequest, config: GatewayConfig): Promise<Identity | null> {
  const header = req.headers.authorization ?? '';
  if (!/^Bearer\s+/i.test(header)) return null;
  const token = header.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;
  const crypto = await loadCrypto();
  const { createHash, timingSafeEqual } = crypto;
  // The shared secret is compared in constant time, exactly like the registry.
  if (config.mcpSharedSecret && secretEquals(token, config.mcpSharedSecret, crypto)) {
    return { kind: 'mcp', email: config.ownerEmail, scopes: ALL_SCOPES, actor: 'mcp-shared' };
  }
  const digest = createHash('sha256').update(token).digest('hex');
  for (const [clientId, client] of Object.entries(config.mcpClients)) {
    const expected = Buffer.from(client.secretSha256, 'hex');
    const actual = Buffer.from(digest, 'hex');
    if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
      return { kind: 'mcp', email: config.ownerEmail, sub: clientId, scopes: client.scopes, actor: `mcp:${clientId}` };
    }
  }
  return null;
}

async function identify(req: GatewayRequest, config: GatewayConfig, now: number): Promise<Identity> {
  // The MCP adapter supplies identity explicitly; never trust client headers.
  if (req.scopes) {
    return { kind: 'mcp', email: config.ownerEmail, scopes: req.scopes, actor: req.actor ?? 'mcp' };
  }
  const bearer = await mcpIdentity(req, config);
  if (bearer) return bearer;

  // Native clients use the same signed session format as the browser, but send
  // it as a bearer token because React Native has no browser cookie jar.
  const nativeBearer = req.headers.authorization?.match(/^Bearer\s+(.+)$/i)?.[1];
  if (nativeBearer && config.sessionSecret) {
    const payload = verifySessionToken(nativeBearer.trim(), config.sessionSecret, now);
    if (payload?.purpose === 'native' && !payload.scopes && !payload.dev) {
      return { kind: 'owner', email: payload.email, sub: payload.sub, scopes: ALL_SCOPES, actor: 'owner-native' };
    }
  }

  if (config.sessionSecret) {
    const token = parseCookie(req.headers.cookie, SESSION_COOKIE);
    const payload = token ? verifySessionToken(token, config.sessionSecret, now) : null;
    if (payload && payload.purpose !== 'native') {
      // A session carrying scopes was issued to an MCP client, so it is bound
      // to exactly those scopes. A browser session has none and is the owner.
      if (payload.scopes) {
        return { kind: 'mcp', email: payload.email, sub: payload.sub, scopes: payload.scopes, actor: `mcp:${payload.sub}` };
      }
      return {
        kind: 'owner',
        email: payload.email,
        sub: payload.sub,
        scopes: ALL_SCOPES,
        actor: payload.dev ? 'dev-bypass' : 'owner',
      };
    }
  }
  if (config.allowDevBypass) {
    return { kind: 'dev', email: config.ownerEmail || 'dev@localhost', scopes: ALL_SCOPES, actor: 'dev-bypass' };
  }
  return { kind: 'anonymous', scopes: [], actor: 'anonymous' };
}

function requireIdentity(identity: Identity, config: GatewayConfig): void {
  if (identity.kind === 'anonymous') {
    throw gatewayError(401, 'auth_required', 'Sign in as the owner to access financial data.');
  }
  // Defense in depth: even a validly signed session must still match the
  // configured owner, so rotating OWNER_EMAIL immediately locks out the old one.
  if (identity.email && config.ownerEmail && identity.email !== config.ownerEmail) {
    throw gatewayError(403, 'forbidden', 'This account is not the configured owner.');
  }
}

function requireScope(identity: Identity, scope: string): void {
  if (identity.kind === 'owner' || identity.kind === 'dev') return;
  if (!identity.scopes.includes(scope)) {
    throw gatewayError(403, 'forbidden', `This client is missing the ${scope} scope.`);
  }
}

/* ─────────────────────────── body / request hygiene ─────────────────────────── */

function assertBodySize(req: GatewayRequest, config: GatewayConfig): void {
  const declared = Number(req.headers['content-length'] ?? '0');
  if (Number.isFinite(declared) && declared > config.maxBodyBytes) {
    throw gatewayError(413, 'upload_too_large', 'The request body is too large.');
  }
  if (typeof req.body === 'string' && Buffer.byteLength(req.body) > config.maxBodyBytes) {
    throw gatewayError(413, 'upload_too_large', 'The request body is too large.');
  }
  if (req.body !== null && typeof req.body === 'object' && Buffer.byteLength(JSON.stringify(req.body)) > config.maxBodyBytes) {
    throw gatewayError(413, 'upload_too_large', 'The request body is too large.');
  }
}

/* ─────────────────────────── auth routes ─────────────────────────── */

async function handleAuthSession(req: GatewayRequest, config: GatewayConfig, deps: Deps): Promise<GatewayResponse> {
  const now = (deps.now ?? Date.now)();
  const secure = config.isProduction || (req.headers['x-forwarded-proto'] || '').startsWith('https');

  if (req.method === 'GET') {
    const identity = await identify(req, config, now);
    if (identity.kind === 'owner' || identity.kind === 'dev') {
      requireIdentity(identity, config);
      return json(200, { authenticated: true, email: identity.email, mode: identity.kind === 'dev' ? 'dev' : 'session' });
    }
    return json(200, { authenticated: false, authConfigured: authConfigured(config) });
  }

  if (req.method === 'POST') {
    if (!authConfigured(config)) throw gatewayError(503, 'auth_not_configured', 'Owner authentication is not configured on the server.');
    assertSameOrigin(req);
    assertBodySize(req, config);
    const credential = (req.body as { credential?: unknown } | undefined)?.credential;
    if (typeof credential !== 'string' || !credential) throw gatewayError(400, 'validation_failed', 'Missing Google ID token credential.');
    const claims = await (deps.verifyIdToken ?? verifyGoogleIdToken)({
      jwt: credential,
      audience: config.googleClientId,
      allowedEmail: config.ownerEmail,
      now,
    });
    const native = (req.body as { client?: unknown } | undefined)?.client === 'native';
    const exp = Math.floor(now / 1000) + SESSION_TTL_SECONDS;
    const token = createSessionToken(
      { sub: claims.sub, email: claims.email.toLowerCase(), exp, ...(native ? { purpose: 'native' as const } : {}) },
      config.sessionSecret,
    );
    return native
      ? json(200, { authenticated: true, email: claims.email.toLowerCase(), mode: 'native', token, expiresAt: exp * 1000 })
      : json(200, { authenticated: true, email: claims.email.toLowerCase(), mode: 'session' }, { 'set-cookie': sessionCookie(token, { secure }) });
  }

  if (req.method === 'DELETE') {
    assertSameOrigin(req);
    return json(200, { authenticated: false }, { 'set-cookie': sessionCookie('', { secure, maxAge: 0 }) });
  }
  throw gatewayError(405, 'method_not_allowed', 'Unsupported auth method.');
}

/* ─────────────────────────── finance reads ─────────────────────────── */

const STALE_TTL_SECONDS = 900;

/** Fetch one upstream read through the cache, with a stale fallback. */
async function cachedRead(segment: string, query: Record<string, string>, config: GatewayConfig, deps: Deps, cache: KeyValueCache): Promise<{ value: unknown; stale: boolean }> {
  const key = cacheKey(segment, query);
  try {
    // Never join a pre-write read from another request. A mutation may have
    // completed on another instance while that older read is still in flight.
    const data = await callRead(READ_ACTIONS[segment], query, config, deps.fetchAppsScript ?? fetch);
    const encoded = JSON.stringify(data);
    cache.put(`stale:${key}`, encoded, STALE_TTL_SECONDS);
    return { value: data, stale: false };
  } catch (err) {
    const stale = cache.get(`stale:${key}`);
    if (stale && err instanceof GatewayError && ['sheet_unavailable', 'upstream_timeout', 'rate_limited'].includes(err.code)) {
      // Upstream failed (timeout/quota) — degrade to the last known data.
      return { value: JSON.parse(stale), stale: true };
    }
    throw err;
  }
}

/**
 * Check that the deployed Apps Script is the version this gateway expects.
 *
 * The common setup fault is a Web App deployed from an older revision: the
 * endpoint is reachable, the token works, and any action added since answers
 * `invalid_action`. Naming that here turns a confusing "cannot reach the
 * service" on an arbitrary screen into one actionable line in diagnostics.
 *
 * One probe, not one per action: this runs on a health call and every round trip
 * to Apps Script costs over a second. `PROBE_ACTION` is deliberately a late
 * addition, so a stale deployment fails the probe; the screen that needs a
 * different missing action reports that one by name.
 */
const PROBE_ACTION = 'getForecastInput';

async function probeAppsScript(config: GatewayConfig, deps: Deps): Promise<{ appsScript?: { reachable: boolean; error?: string; outdated?: boolean; missingAction?: string } }> {
  if (!config.appsScriptUrl || !config.appsScriptToken) {
    return { appsScript: { reachable: false, error: 'APPS_SCRIPT_URL and APPS_SCRIPT_API_TOKEN are not set on the server.' } };
  }
  try {
    await callRead(PROBE_ACTION, {}, config, deps.fetchAppsScript ?? fetch);
    return { appsScript: { reachable: true } };
  } catch (failure) {
    if (failure instanceof GatewayError && failure.code === 'invalid_action') {
      return { appsScript: { reachable: true, outdated: true, missingAction: PROBE_ACTION } };
    }
    return { appsScript: { reachable: false, error: failure instanceof Error ? failure.message : String(failure) } };
  }
}

async function handleDerived(
  segment: string,
  req: GatewayRequest,
  config: GatewayConfig,
  deps: Deps,
  cache: KeyValueCache,
  requestId: string,
): Promise<{ value: unknown; stale: boolean }> {
  const query = req.query;
  const currency = (query.currency === 'USD' ? 'USD' : 'EUR') as 'EUR' | 'USD';

  if (segment === 'health') {
    const configProblems = validateProductionConfig(config).map((problem) => problem.message);
    return {
      value: ServiceHealthSchema.parse({
        writesEnabled: config.writesEnabled,
        writeBlockReason: writeBlockReason(config),
        authConfigured: authConfigured(config),
        financeConfigured: financeConfigured(config),
        ownerEmail: config.ownerEmail || undefined,
        appSheets: (deps.appSheets ?? []).map((name) => ({ name, exists: true, managed: true })),
        ...(configProblems.length ? { configProblems } : {}),
        ...(await probeAppsScript(config, deps)),
      }),
      stale: false,
    };
  }

  const [accountsRes, dashboardRes, pendingRes, debtsRes, budgetRes, carGoalRes, invoicesRes, recurringRes, clientsRes] = await Promise.all([
    cachedRead('accounts', {}, config, deps, cache),
    cachedRead('dashboard', {}, config, deps, cache),
    cachedRead('pending', {}, config, deps, cache),
    cachedRead('debts', {}, config, deps, cache),
    cachedRead('budget', {}, config, deps, cache),
    cachedRead('car-goal', {}, config, deps, cache),
    cachedRead('invoices', { page: '1', pageSize: '200' }, config, deps, cache),
    cachedRead('recurring', {}, config, deps, cache),
    cachedRead('clients', {}, config, deps, cache),
  ]);

  const inputsStale = [accountsRes, dashboardRes, pendingRes, debtsRes, budgetRes, carGoalRes, invoicesRes, recurringRes, clientsRes].some((result) => result.stale);

  void accountsRes;
  const dashboard = DashboardSchema.parse(dashboardRes.value);
  const pending = (pendingRes.value as { items: PendingPayment[] }).items;
  const debts = (debtsRes.value as { items: Debt[] }).items;
  const budget = BudgetSchema.parse(budgetRes.value);
  const carGoal = CarGoalSchema.parse(carGoalRes.value);
  const invoices = (invoicesRes.value as { items: Invoice[] }).items;
  const recurring = (recurringRes.value as { items: RecurringRule[] }).items;
  const clients = (clientsRes.value as { items: Client[] }).items;

  if (segment === 'overview') {
    const utilization = calculateBudgetUtilization(budget);
    return {
      value: OverviewSchema.parse({
        asOf: dashboard.asOf,
        month: dashboard.month,
        balances: dashboard.totalBalance,
        availableMoneyCents: dashboard.availableMoneyCents,
        monthlyIncomeCents: dashboard.monthlyIncome[currency] ?? 0,
        monthlySpendingCents: dashboard.monthlySpending[currency] ?? 0,
        monthlyNetCents: (dashboard.monthlyIncome[currency] ?? 0) - (dashboard.monthlySpending[currency] ?? 0),
        pendingReceivables: dashboard.pendingByCurrency,
        pendingClientCount: dashboard.pendingClientCount,
        debtRemainingCents: calculateDebtTotal(debts),
        carGoal,
        budgetHealth: {
          limitCents: utilization.total.limitCents,
          spentCents: utilization.total.spentCents,
          utilizationPercent: utilization.total.utilizationPercent,
          overBudget: utilization.total.overBudget,
        },
        writeCapability: { enabled: config.writesEnabled, reason: writeBlockReason(config) },
      }),
      stale: inputsStale,
    };
  }

  // Every remaining derived read needs the ledger.
  const transactionsRes = await cachedRead('transactions', { page: '1', pageSize: '200' }, config, deps, cache);
  const transactions = (transactionsRes.value as { items: Transaction[] }).items;
  const asOf = dashboard.asOf;
  const month = dashboard.month;

  if (segment === 'analytics-live') {
    const forecast30 = calculateForecast(
      { asOf, startingBalanceCents: dashboard.totalBalance[currency] ?? 0, currency, transactions, pending, invoices, recurring, budget },
      [30],
    )[0];
    const avgSpending = calculateAverageMonthlySpending(transactions, month, 3, currency);
    const available = Math.max(0, (dashboard.totalBalance[currency] ?? 0) - budget.protectedReserveCents);
    return {
      value: AnalyticsSchema.parse({
        asOf,
        month,
        currency,
        ytd: calculateYearToDate(transactions, month.slice(0, 4), currency),
        rolling: [30, 90, 180].map((days) => calculateRollingWindow(transactions, asOf, days, currency)),
        averages: { monthlyIncomeCents: calculateAverageMonthlyIncome(transactions, month, 3, currency), monthlySpendingCents: avgSpending, periods: 3 },
        receivables: calculateReceivables(pending, asOf, currency),
        receivablesAging: receivablesAging(pending, asOf, currency),
        totalDebtRemainingCents: calculateDebtTotal(debts),
        activeDebtCount: debts.filter((d) => isOpenStatus(d.status)).length,
        budget: calculateBudgetUtilization(budget),
        cashRunwayMonths: calculateCashRunwayMonths(available, avgSpending),
        projectedEndOfMonthCents: calculateProjectedEndOfMonth(available, month, asOf, forecast30),
        carGoal: calculateCarGoalProjection(carGoal.currentCents, carGoal.targetCents, carGoal.minimumMonthlyCents, avgSpending, month),
        incomeByClient: incomeByClient(transactions, currency),
        incomeByProject: incomeByProject(transactions, currency),
        expenseByCategory: expenseByCategory(transactions, currency),
      }),
      stale: inputsStale || transactionsRes.stale,
    };
  }

  if (segment === 'forecast') {
    return {
      value: ForecastSchema.parse({
        asOf,
        currency,
        startingBalanceCents: dashboard.totalBalance[currency] ?? 0,
        horizons: calculateForecast({
          asOf,
          startingBalanceCents: dashboard.totalBalance[currency] ?? 0,
          currency,
          transactions,
          pending,
          invoices,
          recurring,
          budget,
        }),
      }),
      stale: inputsStale || transactionsRes.stale,
    };
  }

  if (segment === 'search') {
    const needle = String(req.query.q ?? '').trim().toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(req.query.limit ?? 20) || 20));
    if (!needle) return { value: SearchResultSchema.parse({ query: '', total: 0, truncated: false, groups: [] }), stale: false };
    const matches = (text: string) => text.toLowerCase().includes(needle);
    const groups: { kind: string; items: Record<string, unknown>[] }[] = [];

    const tx = transactions
      .filter((t) => matches([t.description, t.account, t.category, t.note ?? '', t.client ?? '', t.project ?? ''].join(' ')))
      .slice(0, limit)
      .map((t) => ({ kind: 'transaction' as const, id: t.id, title: t.description, subtitle: `${t.account} · ${t.category}`, amountCents: toCents(t.amount), currency: t.currency, date: t.date }));
    if (tx.length) groups.push({ kind: 'transaction', items: tx });

    const inv = invoices
      .filter((i) => matches([i.invoiceNumber, i.clientName, i.clientCompany ?? '', i.clientEmail ?? ''].join(' ')))
      .slice(0, limit)
      .map((i) => ({ kind: 'invoice' as const, id: i.id, title: i.invoiceNumber, subtitle: i.clientName, amountCents: i.remainingCents, currency: i.currency, date: i.issueDate }));
    if (inv.length) groups.push({ kind: 'invoice', items: inv });

    const pend = pending
      .filter((p) => matches([p.client, p.note ?? ''].join(' ')))
      .slice(0, limit)
      .map((p) => ({ kind: 'pending' as const, id: p.id, title: p.client, subtitle: p.note, amountCents: p.amountCents, currency: p.currency, date: p.addedAt }));
    if (pend.length) groups.push({ kind: 'pending', items: pend });

    const dbt = debts
      .filter((d) => matches([d.creditor, d.type, d.note ?? ''].join(' ')))
      .slice(0, limit)
      .map((d) => ({ kind: 'debt' as const, id: d.id, title: d.creditor, subtitle: d.type, amountCents: d.remainingAmountCents, currency: 'EUR' as const }));
    if (dbt.length) groups.push({ kind: 'debt', items: dbt });

    const cl = clients
      .filter((c) => matches([c.name, c.company ?? '', c.email ?? ''].join(' ')))
      .slice(0, limit)
      .map((c) => ({ kind: 'client' as const, id: c.id, title: c.name, subtitle: c.company }));
    if (cl.length) groups.push({ kind: 'client', items: cl });

    const total = groups.reduce((sum, g) => sum + g.items.length, 0);
    return { value: SearchResultSchema.parse({ query: needle, total, truncated: total >= limit, groups }), stale: inputsStale || transactionsRes.stale };
  }

  throw gatewayError(404, 'not_found', 'Unknown finance endpoint.');
}

async function handleFinanceRead(segment: string, req: GatewayRequest, config: GatewayConfig, deps: Deps, cache: KeyValueCache, requestId: string): Promise<GatewayResponse> {
  if (segment === 'health') {
    const { value } = await handleDerived('health', req, config, deps, cache, requestId);
    return json(200, { ok: true, data: value });
  }

  const derived = ['overview', 'analytics-live', 'forecast', 'search'];
  if (derived.includes(segment)) {
    const { value, stale } = await handleDerived(segment, req, config, deps, cache, requestId);
    return json(200, { ok: true, data: value }, stale ? { 'x-finance-stale': '1' } : undefined);
  }

  const { value, stale } = await cachedRead(segment, req.query, config, deps, cache);
  return json(200, { ok: true, data: value }, stale ? { 'x-finance-stale': '1' } : undefined);
}

/**
 * Owner-safe MCP integration status for the web "AI & MCP" dashboard.
 *
 * The tool and resource registries are imported DYNAMICALLY so the MCP SDK is
 * never loaded for a normal `/api/finance` request — and never loaded here
 * either, because `tools.ts` / `resources.ts` are SDK-free by design. Only
 * derived, non-secret metadata is returned: never a bearer token, a secret hash
 * or the raw `MCP_CLIENTS` string. Scope configuration stays server-side; this
 * route lets the browser SEE it, not change it.
 */
async function handleMcpStatus(config: GatewayConfig, _requestId: string): Promise<GatewayResponse> {
  const [{ TOOLS }, { RESOURCES }, { PROTOCOL_VERSION }] = await Promise.all([
    import('../../apps/mcp-server/src/tools.ts'),
    import('../../apps/mcp-server/src/resources.ts'),
    import('../../apps/mcp-server/src/adapter.ts'),
  ]);
  const scopeIds = ['finance.read', 'finance.write', 'finance.invoices', 'finance.admin'] as const;
  const scopes = scopeIds.map((id) => ({
    id,
    readOnlyTools: TOOLS.filter((tool) => tool.scope === id && tool.readOnly).length,
    writeTools: TOOLS.filter((tool) => tool.scope === id && !tool.readOnly).length,
    destructiveTools: TOOLS.filter((tool) => tool.scope === id && tool.destructive).length,
  }));
  // Client ids and scopes are public labels; the secret hash is deliberately dropped.
  const clients = Object.entries(config.mcpClients).map(([id, client]) => ({ id, scopes: client.scopes }));
  const value = McpStatusSchema.parse({
    configured: Boolean(config.mcpSharedSecret || clients.length),
    endpoint: '/mcp',
    transports: ['streamable-http', 'stdio'],
    protocolVersion: PROTOCOL_VERSION,
    environment: config.isProduction ? 'production' : 'development',
    toolCount: TOOLS.length,
    resourceCount: RESOURCES.length,
    registeredClientCount: clients.length + (config.mcpSharedSecret ? 1 : 0),
    scopes,
    clients,
    tools: TOOLS.map((tool) => ({
      name: tool.name,
      title: tool.title,
      description: tool.description,
      scope: tool.scope,
      readOnly: tool.readOnly,
      destructive: tool.destructive,
    })),
    resources: RESOURCES.map((resource) => ({
      uri: resource.uri,
      name: resource.name,
      description: resource.description,
      mimeType: resource.mimeType,
    })),
  });
  return json(200, { ok: true, data: value });
}

/* ─────────────────────────── mutations ─────────────────────────── */

/** REST path + method → write action key. */
const MUTATION_ROUTES: { method: string; pattern: RegExp; key: WriteActionKey; scope: string }[] = [
  { method: 'POST', pattern: /^\/api\/finance\/transactions$/, key: 'transactions:create', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/transactions\/([^/]+)$/, key: 'transactions:update', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/transactions\/([^/]+)\/void$/, key: 'transactions:void', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/transactions\/([^/]+)\/attachment$/, key: 'transactions:attach', scope: 'finance.write' },
  { method: 'DELETE', pattern: /^\/api\/finance\/transactions\/([^/]+)\/attachment$/, key: 'transactions:detach', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/pending$/, key: 'pending:create', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/pending\/([^/]+)$/, key: 'pending:update', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/pending\/([^/]+)\/mark-paid$/, key: 'pending:mark-paid', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/pending\/([^/]+)\/cancel$/, key: 'pending:cancel', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/debts$/, key: 'debts:create', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/debts\/([^/]+)$/, key: 'debts:update', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/debts\/([^/]+)\/payment$/, key: 'debts:payment', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/debts\/([^/]+)\/close$/, key: 'debts:close', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/budget$/, key: 'budget:update', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/car-goal$/, key: 'car-goal:update', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/clients$/, key: 'clients:create', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/clients\/([^/]+)$/, key: 'clients:update', scope: 'finance.write' },
  { method: 'POST', pattern: /^\/api\/finance\/invoices$/, key: 'invoices:create', scope: 'finance.invoices' },
  { method: 'PATCH', pattern: /^\/api\/finance\/invoices\/([^/]+)$/, key: 'invoices:update', scope: 'finance.invoices' },
  { method: 'POST', pattern: /^\/api\/finance\/invoices\/([^/]+)\/payment$/, key: 'invoices:payment', scope: 'finance.invoices' },
  { method: 'POST', pattern: /^\/api\/finance\/invoices\/([^/]+)\/cancel$/, key: 'invoices:cancel', scope: 'finance.invoices' },
  { method: 'POST', pattern: /^\/api\/finance\/invoices\/([^/]+)\/duplicate$/, key: 'invoices:duplicate', scope: 'finance.invoices' },
  { method: 'POST', pattern: /^\/api\/finance\/recurring$/, key: 'recurring:create', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/recurring\/([^/]+)$/, key: 'recurring:update', scope: 'finance.write' },
  { method: 'PATCH', pattern: /^\/api\/finance\/settings$/, key: 'settings:update', scope: 'finance.admin' },
  { method: 'POST', pattern: /^\/api\/finance\/workbook\/setup$/, key: 'workbook:setup', scope: 'finance.admin' },
];

/** Accept DELETE on a collection as a body-carrying POST, per the brief. */
const METHOD_ALIASES: Record<string, string> = { PUT: 'PATCH' };

async function handleMutation(req: GatewayRequest, config: GatewayConfig, deps: Deps, cache: KeyValueCache, identity: Identity, requestId: string): Promise<GatewayResponse> {
  const method = METHOD_ALIASES[req.method] ?? req.method;
  const path = req.path.replace(/\/+$/, '');

  const known = MUTATION_ROUTES.some((route) => route.pattern.test(path));
  if (!known && /^\/api\/finance\//.test(path)) {
    // A path that exists for reads but not writes must not silently 405 a POST.
    const readSegment = path.slice('/api/finance/'.length).split('/')[0];
    if (READ_ACTIONS[readSegment] || readSegment === 'health') {
      throw gatewayError(405, 'method_not_allowed', `The ${readSegment} endpoint is read-only.`);
    }
  }

  const route = MUTATION_ROUTES.find((candidate) => candidate.method === method && candidate.pattern.test(path));
  if (!route) {
    throw gatewayError(path.startsWith('/api/finance/') ? 405 : 404, 'method_not_allowed', 'Unsupported method or endpoint for this resource.');
  }

  requireScope(identity, route.scope);
  assertSameOrigin(req);
  assertBodySize(req, config);

  if (!config.writesEnabled) {
    throw gatewayError(503, 'writes_disabled', writeBlockReason(config) ?? 'Writes are disabled.');
  }
  if (!financeConfigured(config)) throw gatewayError(503, 'config_missing', 'The Sheets upstream is not configured on the server.');

  const match = path.match(route.pattern);
  const entityId = match?.[1] ? decodeURIComponent(match[1]) : undefined;
  const rawBody = { ...(req.body && typeof req.body === 'object' ? req.body : {}) } as Record<string, unknown>;

  // A client may send the idempotency key in the body or as a header; the header
  // wins because it survives a body rewrite by an interceptor.
  const headerKey = req.headers['idempotency-key'];
  if (headerKey) rawBody.idempotencyKey = headerKey;

  const schema = (WRITE_REQUEST_SCHEMAS as Record<string, { safeParse: (v: unknown) => { success: true; data: unknown } | { success: false; error: { issues: { path: (string | number)[]; message: string }[] } } }>)[route.key];
  let body: Record<string, unknown>;
  if (schema) {
    const parsed = schema.safeParse(rawBody);
    if (!parsed.success) {
      throw gatewayError(
        400,
        'validation_failed',
        'The request is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), message: issue.message })),
      );
    }
    body = parsed.data as Record<string, unknown>;
  } else {
    body = rawBody;
  }

  // The route's entity id is authoritative and belongs to the URL, never the
  // body. Re-applying it AFTER validation is what makes this safe: a spoofed
  // body `id` can never win (the schema strips it and this overwrites it), and a
  // schema that deliberately omits `id` can never silently drop the record this
  // route targets. It therefore reaches Apps Script exactly once, always the
  // URL's value.
  if (entityId) body.id = entityId;

  const result = await callWrite(
    { action: route.key, body, actor: identity.actor, source: req.source ?? (identity.actor === 'owner-native' ? 'mobile' : 'web'), requestId },
    config,
    deps.fetchAppsScript ?? fetch,
  );

  // Only a successful write invalidates the cache.
  const targets = WRITE_INVALIDATES[route.key] ?? [];
  cache.invalidate(targets.flatMap((target) => [`fresh:${target}:`, `stale:${target}:`]));

  return json(200, { ok: true, entity: result.entity, replayed: result.replayed, requestId });
}

/* ─────────────────────────── routing ─────────────────────────── */

export async function handleGateway(rawReq: GatewayRequest, deps: Deps = {}): Promise<GatewayResponse> {
  const config = deps.config ?? loadConfig();
  const now = (deps.now ?? Date.now)();
  const log = deps.logger ?? jsonLogger;
  const cache = deps.cache ?? sharedCache;
  const limiter = deps.rateLimiter ?? sharedRateLimiter;
  const requestId = (deps.newRequestId ?? (() => `req_${Math.random().toString(36).slice(2, 12)}${now.toString(36)}`))();
  const path = rawReq.path.replace(/\/+$/, '') || '/';
  const route = routeOf(path);
  const started = Date.now();
  let retryAfterSeconds: number | undefined;

  try {
    // Production fails closed: a misconfigured deployment must not serve
    // unauthenticated, unverifiable or read-only-by-accident financial data.
    const problems = validateProductionConfig(config);
    if (problems.length) {
      log({ requestId, method: rawReq.method, route, status: 503, durationMs: Date.now() - started, code: 'config_missing' });
      return {
        status: 503,
        body: {
          ok: false,
          error: {
            code: 'config_missing',
            message: `The deployment is not correctly configured: ${problems.map((p) => p.message).join(' ')}`,
            requestId,
          },
        },
        headers: { 'x-request-id': requestId, 'x-content-type-options': 'nosniff' },
      };
    }

    const identity = await identify(rawReq, config, now);

    const requestLimiter = identity.kind === 'anonymous' ? (deps.rateLimiter ?? anonymousRateLimiter) : limiter;
    const limit = requestLimiter.check(
      `${identity.kind}:${identity.sub ?? identity.email ?? clientIp(rawReq)}`,
      now,
      config.rateLimitMax,
      config.rateLimitWindowMs,
    );
    if (!limit.allowed) {
      retryAfterSeconds = limit.retryAfterSeconds;
      throw gatewayError(429, 'rate_limited', 'Too many requests. Slow down and try again shortly.');
    }

    let response: GatewayResponse;
    if (path === '/api/auth/session') {
      response = await handleAuthSession(rawReq, config, deps);
    } else if (path.startsWith('/api/finance/')) {
      requireIdentity(identity, config);
      if (rawReq.method === 'GET' || rawReq.method === 'HEAD') {
        const segment = path.slice('/api/finance/'.length);
        if (segment === 'integrations/mcp/status') {
          response = await handleMcpStatus(config, requestId);
        } else if (!READ_ACTIONS[segment] && !['overview', 'analytics-live', 'forecast', 'search', 'health'].includes(segment)) {
          throw gatewayError(404, 'not_found', 'Unknown finance endpoint.');
        } else {
          response = await handleFinanceRead(segment, rawReq, config, deps, cache, requestId);
        }
      } else {
        response = await handleMutation(rawReq, config, deps, cache, identity, requestId);
      }
    } else {
      throw gatewayError(404, 'not_found', 'Unknown endpoint.');
    }

    log({
      requestId,
      method: rawReq.method,
      route,
      status: response.status,
      durationMs: Date.now() - started,
      source: identity.kind === 'mcp' ? 'mcp' : undefined,
      stale: response.headers?.['x-finance-stale'] === '1',
    });
    return { ...response, headers: { ...response.headers, 'cache-control': 'no-store', 'x-request-id': requestId, 'x-content-type-options': 'nosniff' } };
  } catch (err) {
    if (err instanceof GatewayError) {
      log({ requestId, method: rawReq.method, route, status: err.status, durationMs: Date.now() - started, code: err.code });
      return {
        status: err.status,
        body: { ok: false, error: { code: err.code, message: err.message, fieldErrors: err.fieldErrors, requestId } },
        headers: { 'cache-control': 'no-store', 'x-request-id': requestId, 'x-content-type-options': 'nosniff', ...(retryAfterSeconds ? { 'retry-after': String(retryAfterSeconds) } : {}) },
      };
    }
    log({ requestId, method: rawReq.method, route, status: 500, durationMs: Date.now() - started, code: 'internal' });
    return {
      status: 500,
      body: { ok: false, error: { code: 'internal', message: 'Unexpected gateway error.', requestId } },
      headers: { 'x-request-id': requestId, 'x-content-type-options': 'nosniff' },
    };
  }
}

export { createRateLimiter };
export type { Deps as GatewayDeps, Identity };
