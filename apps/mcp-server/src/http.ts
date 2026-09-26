/**
 * Remote MCP transport: Streamable HTTP.
 *
 * Deployed as a Vercel function at POST/GET/DELETE /mcp for ChatGPT and other
 * remote MCP hosts. It uses the official SDK's stateless Streamable HTTP
 * transport — no legacy HTTP+SSE, no hand-rolled protocol.
 *
 * Authentication: an `Authorization: Bearer <token>` header, verified in
 * constant time against the SHA-256 digests in MCP_CLIENTS. The token itself is
 * never logged, never echoed, and never persisted; it is exchanged in-process
 * for a short-lived gateway session bound to the client's scopes.
 */
import * as cryptoModule from 'node:crypto';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { loadConfig, validateProductionConfig, type GatewayConfig } from '../../../api/_lib/config.ts';
import { handleGateway, type GatewayDeps } from '../../../api/_lib/handler.ts';
import { silentLogger } from '../../../api/_lib/logger.ts';
import { configForPrincipal, issueMcpSession, tokenMatches, type McpPrincipal } from '../../../api/_lib/mcp-session.ts';
import { createFinanceMcpServer, SERVER_INFO } from './server.ts';
import type { GatewayRequest } from '../../../api/_lib/types.ts';
import { ALL_SCOPES, McpToolError, type GatewayCall, type Principal, type Scope } from './adapter.ts';

type VercelLike = {
  method?: string;
  url?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type Res = {
  status(code: number): Res;
  setHeader(name: string, value: string | string[]): Res;
  end(body?: string): void;
  on?: (event: string, listener: () => void) => void;
};

const MAX_BODY_BYTES = 512 * 1024;

const header = (headers: Record<string, string | string[] | undefined>, name: string): string => {
  const value = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(value) ? String(value[0] ?? '') : String(value ?? '');
};

/** Verify the bearer token and mint the principal. Returns null when invalid. */
export const authenticate = (req: VercelLike, config: GatewayConfig): { principal: Principal; session: McpPrincipal } | null => {
  const auth = header(req.headers, 'authorization');
  if (!/^Bearer\s+/i.test(auth)) return null;
  const token = auth.replace(/^Bearer\s+/i, '').trim();
  if (!token) return null;

  if (config.mcpSharedSecret && tokenMatches(token, config.mcpSharedSecret)) {
    const session = issueMcpSession({ config, clientId: 'shared', scopes: [...ALL_SCOPES] });
    return { principal: { clientId: 'shared', scopes: [...ALL_SCOPES], actor: 'mcp:shared' }, session };
  }

  for (const [clientId, client] of Object.entries(config.mcpClients)) {
    const { createHash } = cryptoModule;
    if (tokenMatches(createHash('sha256').update(token).digest('hex'), client.secretSha256)) {
      const scopes = client.scopes as Scope[];
      const session = issueMcpSession({ config, clientId, scopes });
      return { principal: { clientId, scopes, actor: `mcp:${clientId}` }, session };
    }
  }
  return null;
};

/** The gateway call bound to one authenticated principal's scopes. */
export const createPrincipalCall = (config: GatewayConfig, principal: Principal, session: McpPrincipal): GatewayCall => {
  const scoped = configForPrincipal(config, session);
  const deps: GatewayDeps = {
    config: scoped,
    logger: silentLogger,
    cache: { get: () => null, put: () => {}, invalidate: () => 0, reset: () => undefined, size: () => 0 },
    rateLimiter: { check: () => ({ allowed: true, remaining: 999, retryAfterSeconds: 0 }), reset: () => undefined, size: () => 0 },
  };
  const principalWithScopes: Principal = principal;
  return async (req: GatewayRequest) => {
    // Re-stamp the principal on every call: a resource can never borrow a
    // wider identity than the token that authenticated the request.
    const stamped: GatewayRequest = { ...req, scopes: principalWithScopes.scopes, actor: principalWithScopes.actor, source: 'mcp' };
    return handleGateway(stamped, deps);
  };
};

const toWebRequest = async (req: VercelLike): Promise<Request> => {
  const method = (req.method ?? 'POST').toUpperCase();
  const url = new URL(req.url ?? '/mcp', 'http://mcp.local');
  let body: string | undefined;
  if (method === 'POST' || method === 'PUT' || method === 'PATCH') {
    body = typeof req.body === 'string' ? req.body : req.body === undefined ? '' : JSON.stringify(req.body);
    if (body.length > MAX_BODY_BYTES) throw new McpToolError('upload_too_large', 'The request body is too large.');
  }
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    headers.set(key, Array.isArray(value) ? String(value[0] ?? '') : String(value));
  }
  return new Request(url, { method, headers, body: body ?? undefined });
};

const writeResponse = async (res: Res, webResponse: Response): Promise<void> => {
  res.status(webResponse.status);
  webResponse.headers.forEach((value, key) => res.setHeader(key, value));
  // No wildcard CORS: this endpoint is bearer-authenticated, not public.
  res.setHeader('Access-Control-Allow-Origin', 'https://chatgpt.com');
  res.setHeader('Access-Control-Expose-Headers', 'mcp-session-id, mcp-protocol-version');
  res.end(await webResponse.text());
};

const jsonError = (res: Res, status: number, code: string, message: string): void => {
  res.status(status);
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: `${code}: ${message}` }, id: null }));
};

/** A fresh server + transport per request: stateless, horizontally scalable. */
export const handleMcpRequest = async (req: VercelLike, res: Res, config: GatewayConfig = loadConfig()): Promise<void> => {
  const method = (req.method ?? 'POST').toUpperCase();
  if (!['POST', 'GET', 'DELETE'].includes(method)) {
    jsonError(res, 405, 'method_not_allowed', 'Use POST, GET or DELETE.');
    return;
  }

  const problems = validateProductionConfig(config);
  if (problems.length) {
    jsonError(res, 503, 'config_missing', problems.map((p) => p.message).join(' '));
    return;
  }

  const auth = authenticate(req, config);
  if (!auth) {
    // 401 with the challenge the MCP spec expects, never a token hint.
    res.status(401);
    res.setHeader('WWW-Authenticate', 'Bearer realm="finance", scope="finance.read finance.write finance.invoices finance.admin"');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'unauthorized: a valid bearer token is required.' }, id: null }));
    return;
  }

  let webRequest: Request;
  try {
    webRequest = await toWebRequest(req);
  } catch (error) {
    jsonError(res, 413, 'upload_too_large', error instanceof Error ? error.message : 'The request body is too large.');
    return;
  }

  const call = createPrincipalCall(config, auth.principal, auth.session);
  const server: McpServer = createFinanceMcpServer({ call, principal: auth.principal });

  // Stateless mode (no sessionIdGenerator) so any serverless instance can
  // serve any request. `enableJsonResponse` returns a single JSON response
  // instead of an SSE stream, which is what a serverless function needs.
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });

  try {
    await server.connect(transport);
      // Stateless: the transport answers initialize, tools/list, tools/call and
    // resources/* without any session state between requests.
    const webResponse = await transport.handleRequest(webRequest);
    await writeResponse(res, webResponse);
    return;
  } catch (error) {
    jsonError(res, 500, 'internal', error instanceof Error ? error.message : 'Unexpected MCP error.');
  } finally {
    await transport.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
};

/** Vercel entry point. */
export default async function handler(req: VercelLike, res: Res): Promise<void> {
  await handleMcpRequest(req, res);
}

export { SERVER_INFO };
