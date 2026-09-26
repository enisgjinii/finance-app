/**
 * MCP ↔ gateway adapter.
 *
 * Every tool call is a `handleGateway` request. The MCP server contains NO
 * finance logic of its own: it maps tool arguments onto the same validated
 * mutation/read contracts the web app uses, so there is exactly one finance
 * implementation in the system.
 *
 * Money crosses into the gateway as INTEGER CENTS. Tool schemas take decimal
 * amounts (natural for a language model) and convert once, here, at the
 * boundary — never anywhere else.
 */
import { formatCents, toCents } from '@finance/engine';
import type { GatewayRequest } from '../../../api/_lib/types.ts';

export type Scope = 'finance.read' | 'finance.write' | 'finance.invoices' | 'finance.admin';

/** The MCP protocol revision this server speaks. Kept here so it is importable
 * without the MCP SDK (the gateway's owner-safe diagnostics route reads it). */
export const PROTOCOL_VERSION = '2025-06-18';

export const ALL_SCOPES: Scope[] = ['finance.read', 'finance.write', 'finance.invoices', 'finance.admin'];

export type Principal = {
  clientId: string;
  scopes: Scope[];
  actor: string;
};

export type GatewayCall = (req: GatewayRequest) => Promise<{ status: number; body: unknown; headers?: Record<string, string> }>;

export class McpToolError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
  }
}

export function hasScope(principal: Principal, scope: Scope): boolean {
  return principal.scopes.includes(scope);
}

export function requireScope(principal: Principal, scope: Scope): void {
  if (!hasScope(principal, scope)) {
    throw new McpToolError('forbidden', `This client is missing the ${scope} scope. Ask the owner to grant it.`);
  }
}

/* ─────────────────────────── request construction ─────────────────────────── */

const readOnly = (principal: Principal, path: string, query: Record<string, string | number> = {}): GatewayRequest => ({
  method: 'GET',
  path,
  query: Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])),
  headers: {},
  scopes: principal.scopes,
  actor: principal.actor,
  source: 'mcp',
});

/**
 * A write request. `DELETE` is included because the gateway exposes it for
 * detaching a receipt; nothing financial is ever deleted over it.
 */
const mutation = (principal: Principal, method: 'POST' | 'PATCH' | 'DELETE', path: string, body: Record<string, unknown>): GatewayRequest => ({
  method,
  path,
  query: {},
  headers: {},
  body,
  scopes: principal.scopes,
  actor: principal.actor,
  source: 'mcp',
});

/* ─────────────────────────── response shaping ─────────────────────────── */

/**
 * Unwrap a gateway response. A tool error is returned as an MCP error so the
 * model sees the stable code, never a stack trace.
 */
export function unwrap<T>(response: { status: number; body: unknown }): T {
  const body = response.body as { ok?: boolean; data?: unknown; entity?: unknown; error?: unknown };
  if (response.status >= 400 || body?.ok === false) {
    const error = (body?.error ?? {}) as { code?: string; message?: string; fieldErrors?: { path: string; message: string }[] };
    const detail = error.fieldErrors?.length ? ` (${error.fieldErrors.map((f) => `${f.path}: ${f.message}`).join('; ')})` : '';
    throw new McpToolError(error.code ?? 'internal', `${error.message ?? 'The finance service returned an error.'}${detail}`);
  }
  if (body?.ok !== true) throw new McpToolError('internal', 'The finance service returned an unexpected response.');
  return (body.data ?? body.entity) as T;
}

/** JSON result plus a short human/model-readable line. */
export const result = (data: unknown, summary: string): { content: { type: 'text'; text: string }[]; structuredContent: unknown } => ({
  content: [{ type: 'text', text: summary }],
  structuredContent: data as Record<string, unknown>,
});

/* ─────────────────────────── money formatting ─────────────────────────── */

export type MoneyInput = { amountCents: number; currency: 'EUR' | 'USD' };

/** Decimal amount + currency → integer cents, at the tool boundary. */
export const toCentsInput = (amount: number, currency: 'EUR' | 'USD'): number => {
  if (!Number.isFinite(amount)) throw new McpToolError('validation_failed', 'amount must be a number.');
  return toCents(amount);
};

export const money = (amountCents: number, currency: 'EUR' | 'USD' = 'EUR'): string => formatCents(amountCents, currency);

/** A stable, client-generated idempotency key. */
export const idempotencyKey = (scope: string): string => {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${scope}:${random}`.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
};

export { readOnly, mutation };

/**
 * Extract a Drive file id from a bare id or a `drive.google.com` link.
 *
 * Mirrors the web app's `parseDriveId`: a bare token must be at least 25
 * characters, so hyphenated prose is rejected here rather than becoming a 404
 * from Drive on every attempt. Kept in this module so both clients share one
 * rule and cannot drift.
 */
const DRIVE_HOST = /^https?:\/\/(?:drive|docs)\.google\.com\//i;
const DRIVE_PATH_ID = /\/d\/([A-Za-z0-9_-]{25,})/;
const DRIVE_FOLDER_ID = /\/folders\/([A-Za-z0-9_-]{25,})/;
const DRIVE_QUERY_ID = /[?&]id=([A-Za-z0-9_-]{25,})/;
const BARE_DRIVE_ID = /^[A-Za-z0-9_-]{25,}$/;

export const driveIdFrom = (input: string): string | null => {
  const value = input.trim();
  if (!value) return null;
  if (DRIVE_HOST.test(value)) return DRIVE_PATH_ID.exec(value)?.[1] ?? DRIVE_FOLDER_ID.exec(value)?.[1] ?? DRIVE_QUERY_ID.exec(value)?.[1] ?? null;
  return BARE_DRIVE_ID.test(value) ? value : null;
};
