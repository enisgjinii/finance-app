import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createSessionToken, SESSION_TTL_SECONDS, verifySessionToken, type SessionPayload } from './session.ts';
import type { GatewayConfig } from './config.ts';

/**
 * The bridge between an MCP bearer token and the gateway's session model.
 *
 * A remote MCP client never receives a browser session cookie. Instead the MCP
 * server verifies its own bearer token, then mints a short-lived, in-memory
 * session bound to the scopes that token was granted. Because `handleGateway`
 * takes a `deps.config`, the MCP server can pass a *derived* config whose
 * session secret is this per-process secret and whose owner email is the
 * configured owner — no new finance implementation, and no secret leaves the
 * process.
 */
export type McpPrincipal = {
  clientId: string;
  scopes: string[];
  /** The gateway session this principal is bound to. */
  session: SessionPayload;
  sessionSecret: string;
};

const sessions = new Map<string, McpPrincipal>();

const sweep = (now: number): void => {
  for (const [key, principal] of sessions) {
    if (principal.session.exp * 1000 <= now) sessions.delete(key);
  }
};

export type IssueOptions = {
  config: GatewayConfig;
  clientId: string;
  scopes: string[];
  now?: number;
};

/**
 * Issue (or reuse) a gateway session for a verified MCP client. Scopes are
 * carried in the signed token so a scope change takes effect on the next issue.
 */
export function issueMcpSession(options: IssueOptions): McpPrincipal {
  const now = options.now ?? Date.now();
  sweep(now);
  const existing = sessions.get(options.clientId);
  if (existing && existing.scopes.join(',') === options.scopes.join(',')) return existing;

  // A per-process session secret: a value that never leaves this process and is
  // only ever used to sign a token that is also only ever used in this process.
  const sessionSecret = process.env.MCP_SESSION_SECRET?.trim() || randomUUID() + randomUUID();
  const session = createSessionToken(
    {
      sub: options.clientId,
      email: options.config.ownerEmail,
      exp: Math.floor(now / 1000) + SESSION_TTL_SECONDS,
      scopes: options.scopes,
    },
    sessionSecret,
  );
  const payload = verifySessionToken(session, sessionSecret, now);
  if (!payload) throw new Error('Failed to issue an MCP session.');
  const principal: McpPrincipal = { clientId: options.clientId, scopes: options.scopes, session: payload, sessionSecret };
  sessions.set(options.clientId, principal);
  return principal;
}

export function findMcpSession(clientId: string, config: GatewayConfig, now = Date.now()): McpPrincipal | null {
  sweep(now);
  const principal = sessions.get(clientId);
  if (!principal) return null;
  if (principal.session.email !== config.ownerEmail) return null;
  return principal;
}

export function revokeMcpSession(clientId: string): void {
  sessions.delete(clientId);
}

export function activeMcpSessions(): number {
  return sessions.size;
}

/** Build the gateway config an MCP principal is allowed to use. */
export const configForPrincipal = (config: GatewayConfig, principal: McpPrincipal): GatewayConfig => ({
  ...config,
  // The principal's identity is presented to handleGateway as its own session.
  sessionSecret: principal.sessionSecret,
  ownerEmail: config.ownerEmail,
  allowDevBypass: false,
});

/** Constant-time bearer comparison used by the MCP HTTP entry point. */
export const tokenMatches = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  return left.length === right.length && timingSafeEqual(left, right);
};

/** Derive the client id a bearer token is registered under. */
export const clientIdForToken = (token: string, config: GatewayConfig): string | null => {
  const digest = createHash('sha256').update(token).digest('hex');
  for (const [clientId, client] of Object.entries(config.mcpClients)) {
    if (hmacEquals(client.secretSha256, digest)) return clientId;
  }
  return null;
};

const hmacEquals = (a: string, b: string): boolean => {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
};
