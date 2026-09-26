import { authConfigured, financeConfigured, loadConfig, type GatewayConfig } from './config.ts';
import { callAppsScript, READ_ACTIONS, type FinanceSegment } from './apps-script.ts';
import { dedup, sharedCache, type KeyValueCache } from './memory-cache.ts';
import { parseCookie, sessionCookie, SESSION_COOKIE, createSessionToken, SESSION_TTL_SECONDS, verifySessionToken, type SessionPayload } from './session.ts';
import { verifyGoogleIdToken } from './google.ts';
import { GatewayError, gatewayError, type GatewayRequest, type GatewayResponse } from './types.ts';

/**
 * The gateway. One pure function; both the Vercel catch-all functions and
 * the Vite dev middleware call this, so dev and production behavior match.
 *
 * Phase A surface: GET /api/finance/<read segment> (owner session required),
 * GET/POST/DELETE /api/auth/session. Nothing else is routable — notably the
 * Apps Script write surface does not exist yet and this layer would not
 * expose it if it did.
 */

type Deps = {
  config?: GatewayConfig;
  fetchAppsScript?: typeof fetch;
  verifyIdToken?: typeof verifyGoogleIdToken;
  now?: () => number;
  cache?: KeyValueCache;
};

const json = (status: number, body: unknown, headers?: Record<string, string>): GatewayResponse => ({ status, body, headers });

function requireSession(req: GatewayRequest, config: GatewayConfig, now: number): SessionPayload {
  if (config.sessionSecret) {
    const token = parseCookie(req.headers['cookie'], SESSION_COOKIE);
    const payload = token ? verifySessionToken(token, config.sessionSecret, now) : null;
    if (payload) return payload;
  }
  if (config.allowDevBypass) {
    return { sub: 'dev', email: config.ownerEmail || 'dev@localhost', exp: Math.floor(now / 1000) + 3600, dev: true };
  }
  throw gatewayError(401, 'auth_required', 'Sign in as the owner to access financial data.');
}

function requestOrigin(req: GatewayRequest): string {
  const forwardedProto = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host || '';
  return `${forwardedProto.split(',')[0]}://${host}`;
}

/** Same-origin guard for state-changing requests (cookie auth, §56). */
function assertSameOrigin(req: GatewayRequest): void {
  const origin = req.headers['origin'];
  if (origin && origin !== requestOrigin(req)) {
    throw gatewayError(403, 'forbidden', 'Cross-origin state change is not allowed.');
  }
}

async function handleAuthSession(req: GatewayRequest, config: GatewayConfig, deps: Deps): Promise<GatewayResponse> {
  const now = (deps.now ?? Date.now)();
  const secure = config.isProduction || (req.headers['x-forwarded-proto'] || '').startsWith('https');

  if (req.method === 'GET') {
    if (config.sessionSecret) {
      const token = parseCookie(req.headers['cookie'], SESSION_COOKIE);
      const payload = token ? verifySessionToken(token, config.sessionSecret, now) : null;
      if (payload) return json(200, { authenticated: true, email: payload.email, mode: payload.dev ? 'dev' : 'session' });
    }
    if (config.allowDevBypass) {
      return json(200, { authenticated: true, email: config.ownerEmail || 'dev@localhost', mode: 'dev' });
    }
    return json(200, { authenticated: false, authConfigured: authConfigured(config) });
  }

  if (req.method === 'POST') {
    if (!authConfigured(config)) throw gatewayError(503, 'auth_not_configured', 'Owner authentication is not configured on the server.');
    assertSameOrigin(req);
    const credential = (req.body as { credential?: unknown } | undefined)?.credential;
    if (typeof credential !== 'string' || !credential) throw gatewayError(400, 'validation_failed', 'Missing Google ID token credential.');
    const claims = await (deps.verifyIdToken ?? verifyGoogleIdToken)({
      jwt: credential,
      audience: config.googleClientId,
      allowedEmail: config.ownerEmail,
      now,
    });
    const token = createSessionToken({ sub: claims.sub, email: claims.email.toLowerCase(), exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS }, config.sessionSecret);
    return json(200, { authenticated: true, email: claims.email.toLowerCase(), mode: 'session' }, { 'set-cookie': sessionCookie(token, { secure }) });
  }

  if (req.method === 'DELETE') {
    return json(200, { authenticated: false }, { 'set-cookie': sessionCookie('', { secure, maxAge: 0 }) });
  }
  throw gatewayError(405, 'method_not_allowed', 'Unsupported auth method.');
}

/**
 * Cold Sheet reads can take 25-55s, so authenticated reads are cached in
 * process: 4 minutes fresh, then up to 15 minutes as a stale fallback if the
 * upstream times out. Concurrent identical reads coalesce into one upstream
 * call. Cache lookups happen strictly AFTER the session check — unauthenticated
 * requests can never reach it.
 */
const FRESH_TTL_SECONDS = 240;
const STALE_TTL_SECONDS = 900;

async function handleFinance(req: GatewayRequest, segment: string, config: GatewayConfig, deps: Deps): Promise<GatewayResponse> {
  const action = READ_ACTIONS[segment as FinanceSegment];
  if (!action) throw gatewayError(404, 'not_found', 'Unknown finance endpoint.');
  if (req.method !== 'GET') {
    throw gatewayError(405, 'writes_disabled', 'The finance gateway is read-only in this phase.');
  }
  requireSession(req, config, (deps.now ?? Date.now)());
  if (!financeConfigured(config)) throw gatewayError(503, 'config_missing', 'The Sheets upstream is not configured on the server.');

  const cache = deps.cache ?? sharedCache;
  const key = `${segment}:${JSON.stringify(req.query)}`;
  const fresh = cache.get(`fresh:${key}`);
  if (fresh) return json(200, JSON.parse(fresh));

  try {
    const data = await dedup(key, () => callAppsScript(action, req.query, config, deps.fetchAppsScript ?? fetch));
    const encoded = JSON.stringify(data);
    cache.put(`fresh:${key}`, encoded, FRESH_TTL_SECONDS);
    cache.put(`stale:${key}`, encoded, STALE_TTL_SECONDS);
    return json(200, data);
  } catch (err) {
    const stale = cache.get(`stale:${key}`);
    if (stale) {
      // Upstream failed (timeout/quota) — degrade to the last known data instead of an error screen.
      logGateway(req, 200, 0, 'stale_fallback');
      return json(200, JSON.parse(stale), { 'x-finance-stale': '1' });
    }
    throw err;
  }
}

export async function handleGateway(rawReq: GatewayRequest, deps: Deps = {}): Promise<GatewayResponse> {
  const config = deps.config ?? loadConfig();
  const start = Date.now();
  try {
    const path = rawReq.path.replace(/\/+$/, '') || '/';
    let response: GatewayResponse;
    if (path === '/api/auth/session') {
      response = await handleAuthSession(rawReq, config, deps);
    } else if (path.startsWith('/api/finance/')) {
      response = await handleFinance(rawReq, path.slice('/api/finance/'.length), config, deps);
    } else {
      throw gatewayError(404, 'not_found', 'Unknown endpoint.');
    }
    logGateway(rawReq, response.status, Date.now() - start);
    return response;
  } catch (err) {
    if (err instanceof GatewayError) {
      logGateway(rawReq, err.status, Date.now() - start, err.code);
      return { status: err.status, body: { ok: false, error: { code: err.code, message: err.message } } };
    }
    logGateway(rawReq, 500, Date.now() - start, 'internal');
    return { status: 500, body: { ok: false, error: { code: 'internal', message: 'Unexpected gateway error.' } } };
  }
}

/** Privacy-first logging (§59): route + status + duration only. */
function logGateway(req: GatewayRequest, status: number, ms: number, code?: string): void {
  console.log('[gateway]', req.method, req.path, status, code ?? '', `${ms}ms`);
}
