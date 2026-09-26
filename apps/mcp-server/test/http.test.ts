import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleMcpRequest, authenticate, createPrincipalCall } from '../src/http.ts';
import { loadConfig, type GatewayConfig } from '../../../api/_lib/config.ts';
import { configForPrincipal, issueMcpSession, findMcpSession, revokeMcpSession, activeMcpSessions } from '../../../api/_lib/mcp-session.ts';
import { ALL_SCOPES, type Principal } from '../src/adapter.ts';

type Res = {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  status(code: number): Res;
  setHeader(name: string, value: string | string[]): Res;
  end(body?: string): void;
};

const makeRes = (): Res => {
  const res: Res = {
    statusCode: 200,
    headers: {},
    body: '',
    status(code) {
      res.statusCode = code;
      return res;
    },
    setHeader(name, value) {
      res.headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value);
      return res;
    },
    end(body) {
      res.body = body ?? '';
      return res;
    },
  };
  return res;
};

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

const config = (over: Partial<GatewayConfig> = {}): GatewayConfig => ({
  ...loadConfig({}),
  appsScriptUrl: 'https://script.google.com/macros/s/TEST/exec',
  appsScriptToken: 'server-only-token',
  ownerEmail: 'owner@example.com',
  googleClientId: 'client-id',
  sessionSecret: 'x'.repeat(40),
  isProduction: false,
  writesEnabled: true,
  mcpClients: {
    chatgpt: { secretSha256: sha('chatgpt-secret'), scopes: ['finance.read', 'finance.write', 'finance.invoices'] },
    reader: { secretSha256: sha('reader-secret'), scopes: ['finance.read'] },
  },
  ...over,
});

const JSONRPC_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' } as Record<string, string>;

/** Headers are merged, so a per-test override never drops content negotiation. */
const request = (over: Record<string, unknown> = {}) => {
  const { headers: headerOverride, ...rest } = over;
  return {
    method: 'POST',
    url: '/mcp',
    body: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    ...rest,
    // Headers are merged last so a per-test override never drops negotiation.
    headers: { ...JSONRPC_HEADERS, ...((headerOverride as Record<string, string>) ?? {}) },
  };
};

const JSONRPC_INIT = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
};

/* ─────────────────────────── authentication ─────────────────────────── */

test('a request with no bearer token is 401 with an RFC 6750 challenge', async () => {
  const res = makeRes();
  await handleMcpRequest(request(), res, config());
  assert.equal(res.statusCode, 401);
  assert.match(res.headers['www-authenticate'] ?? '', /Bearer realm="finance"/);
  assert.match(res.headers['www-authenticate'] ?? '', /scope="finance.read/);
  assert.equal(res.body.includes('chatgpt-secret'), false, 'the response must never hint at a credential');
});

test('a wrong bearer token is 401', async () => {
  const res = makeRes();
  await handleMcpRequest(request({ headers: { authorization: 'Bearer wrong-secret' } }), res, config());
  assert.equal(res.statusCode, 401);
  assert.equal(JSON.parse(res.body).error.message.includes('wrong-secret'), false);
});

test('a valid bearer token is accepted and resolves to its scopes', () => {
  const auth = authenticate(request({ headers: { authorization: 'Bearer chatgpt-secret' } }), config());
  assert.ok(auth);
  assert.equal(auth.principal.clientId, 'chatgpt');
  assert.deepEqual(auth.principal.scopes, ['finance.read', 'finance.write', 'finance.invoices']);
  assert.equal(auth.principal.scopes.includes('finance.admin'), false);
});

test('token comparison is scoped per client', () => {
  assert.equal(authenticate(request({ headers: { authorization: 'Bearer reader-secret' } }), config())?.principal.scopes.includes('finance.write'), false);
  assert.equal(authenticate(request({ headers: { authorization: 'Bearer chatgpt-secret' } }), config())?.principal.scopes.includes('finance.read'), true);
});

test('the shared secret, when configured, grants every scope', () => {
  const withShared = config({ mcpSharedSecret: 'shared-value' });
  const auth = authenticate(request({ headers: { authorization: 'Bearer shared-value' } }), withShared);
  assert.deepEqual(auth?.principal.scopes, ALL_SCOPES);
});

test('a misconfigured deployment refuses to serve MCP at all', async () => {
  const res = makeRes();
  await handleMcpRequest(
    request({ headers: { authorization: 'Bearer chatgpt-secret' } }),
    res,
    config({ isProduction: true, sessionSecret: 'short' }),
  );
  assert.equal(res.statusCode, 503);
  assert.match(res.body, /config_missing/);
});

/* ─────────────────────────── principal sessions ─────────────────────────── */

test('an issued session carries the token scopes and is bound to the owner', () => {
  const cfg = config();
  const principal = issueMcpSession({ config: cfg, clientId: 'reader', scopes: ['finance.read'] });
  assert.equal(principal.session.email, cfg.ownerEmail);
  assert.deepEqual(principal.session.scopes, ['finance.read']);
  assert.equal(principal.sessionSecret.length > 16, true);
  revokeMcpSession('reader');
});

test('re-issuing with the same scopes reuses the session; a scope change replaces it', () => {
  const cfg = config();
  const first = issueMcpSession({ config: cfg, clientId: 'scoped', scopes: ['finance.read'] });
  const same = issueMcpSession({ config: cfg, clientId: 'scoped', scopes: ['finance.read'] });
  assert.equal(same.sessionSecret, first.sessionSecret);
  const widened = issueMcpSession({ config: cfg, clientId: 'scoped', scopes: ['finance.read', 'finance.admin'] });
  assert.notEqual(widened.sessionSecret, first.sessionSecret, 'a scope change must mint a new session');
  revokeMcpSession('scoped');
});

test('a session for one owner is not valid for another', () => {
  const first = config();
  const principal = issueMcpSession({ config: first, clientId: 'owner-bound', scopes: ['finance.read'] });
  const second = config({ ownerEmail: 'someone-else@example.com' });
  assert.equal(findMcpSession('owner-bound', second), null);
  assert.ok(findMcpSession('owner-bound', first));
  revokeMcpSession('owner-bound');
});

test('a revoked session is gone', () => {
  const cfg = config();
  issueMcpSession({ config: cfg, clientId: 'revoked', scopes: ['finance.read'] });
  revokeMcpSession('revoked');
  assert.equal(findMcpSession('revoked', cfg), null);
});

test('the derived config disables the dev bypass and the browser session path', () => {
  const cfg = config({ allowDevBypass: true, sessionSecret: 'y'.repeat(40) });
  const principal = issueMcpSession({ config: cfg, clientId: 'derived', scopes: ['finance.read'] });
  const derived = configForPrincipal(cfg, principal);
  assert.equal(derived.allowDevBypass, false);
  assert.equal(derived.ownerEmail, cfg.ownerEmail, 'the principal still resolves to the configured owner');
  assert.equal(derived.appsScriptToken, cfg.appsScriptToken);
  revokeMcpSession('derived');
});

test('activeMcpSessions never leaks a token', () => {
  const cfg = config();
  issueMcpSession({ config: cfg, clientId: 'counted', scopes: ['finance.read'] });
  assert.equal(typeof activeMcpSessions(), 'number');
  revokeMcpSession('counted');
});

/* ─────────────────────────── gateway scoping ─────────────────────────── */

test('a read-only principal cannot reach a write through the gateway', async () => {
  const cfg = config({ writesEnabled: false });
  const session = issueMcpSession({ config: cfg, clientId: 'ro', scopes: ['finance.read'] });
  const call = createPrincipalCall(cfg, { clientId: 'ro', scopes: ['finance.read'], actor: 'mcp:ro' }, session);
  const response = await call({
    method: 'POST',
    path: '/api/finance/transactions',
    query: {},
    headers: {},
    body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' },
  });
  assert.equal(response.status, 403);
  assert.equal((response.body as { error: { code: string } }).error.code, 'forbidden');
  revokeMcpSession('ro');
});

test('a principal cannot smuggle a wider identity through a request', async () => {
  const cfg = config({ writesEnabled: true });
  const session = issueMcpSession({ config: cfg, clientId: 'narrow', scopes: ['finance.read'] });
  const call = createPrincipalCall(cfg, { clientId: 'narrow', scopes: ['finance.read'], actor: 'mcp:narrow' }, session);
  // The incoming request claims every scope; the adapter must overwrite it with
  // the principal's real scopes, so the write is still refused.
  const response = await call({
    method: 'POST',
    path: '/api/finance/transactions',
    query: {},
    headers: { authorization: 'Bearer forged-owner-token' },
    body: { type: 'expense', amountCents: 100, date: '2026-09-26', description: 'x', account: 'Cash' },
    scopes: ALL_SCOPES as never,
    actor: 'mcp:root',
  });
  assert.equal(response.status, 403);
  assert.equal((response.body as { error: { code: string } }).error.code, 'forbidden');
  revokeMcpSession('narrow');
});

/* ─────────────────────────── HTTP surface ─────────────────────────── */

test('an unsupported HTTP method is refused with a JSON-RPC error', async () => {
  const res = makeRes();
  await handleMcpRequest(request({ method: 'PUT', headers: { authorization: 'Bearer chatgpt-secret' } }), res, config());
  assert.equal(res.statusCode, 405);
  assert.match(JSON.parse(res.body).error.message, /method_not_allowed/);
});

test('an oversized body is rejected with 413 before parsing', async () => {
  const res = makeRes();
  const huge = 'x'.repeat(700 * 1024);
  await handleMcpRequest(
    request({ headers: { authorization: 'Bearer chatgpt-secret' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {}, pad: huge } }),
    res,
    config(),
  );
  assert.equal(res.statusCode, 413);
  assert.match(JSON.parse(res.body).error.message, /upload_too_large/);
});

test('the response never sets a wildcard CORS origin', async () => {
  const res = makeRes();
  await handleMcpRequest(request({ headers: { authorization: 'Bearer chatgpt-secret' } }), res, config());
  assert.equal(res.headers['access-control-allow-origin'], 'https://chatgpt.com');
  assert.notEqual(res.headers['access-control-allow-origin'], '*');
  assert.equal(res.headers['access-control-expose-headers']?.includes('mcp-session-id'), true);
});

test('a malformed JSON-RPC body produces an error, never a crash', async () => {
  const res = makeRes();
  await handleMcpRequest(
    request({ headers: { authorization: 'Bearer chatgpt-secret' }, body: { jsonrpc: '2.0', id: 1, method: 'nonsense/method' } }),
    res,
    config(),
  );
  // The transport answers with a JSON-RPC error rather than throwing.
  assert.ok(res.statusCode >= 200 && res.statusCode < 500);
  assert.ok(res.body.length > 0);
});

test('an initialize request is answered with the server identity', async () => {
  const res = makeRes();
  await handleMcpRequest(
    request({ headers: { authorization: 'Bearer chatgpt-secret' } }),
    res,
    config(),
  );
  const text = res.body;
  assert.match(text, /finance-tracker/);
  assert.equal(text.includes('chatgpt-secret'), false, 'the bearer token must never be echoed');
  assert.equal(text.includes('server-only-token'), false, 'the Apps Script token must never leak');
  void JSONRPC_INIT;
});
