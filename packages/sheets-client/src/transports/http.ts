import { FinanceApiError } from '../errors.ts';
import type { Transport, TransportConfig } from '../transport.ts';

export type { TransportConfig };

/** REST path segment for each write action key. */
export const WRITE_PATHS: Record<string, string> = {
  'transactions:create': '/api/finance/transactions',
  'transactions:update': '/api/finance/transactions/:id',
  'transactions:void': '/api/finance/transactions/:id/void',
  'transactions:attach': '/api/finance/transactions/:id/attachment',
  'transactions:detach': '/api/finance/transactions/:id/attachment',
  'pending:create': '/api/finance/pending',
  'pending:update': '/api/finance/pending/:id',
  'pending:mark-paid': '/api/finance/pending/:id/mark-paid',
  'pending:cancel': '/api/finance/pending/:id/cancel',
  'debts:create': '/api/finance/debts',
  'debts:update': '/api/finance/debts/:id',
  'debts:payment': '/api/finance/debts/:id/payment',
  'debts:close': '/api/finance/debts/:id/close',
  'budget:update': '/api/finance/budget',
  'car-goal:update': '/api/finance/car-goal',
  'clients:create': '/api/finance/clients',
  'clients:update': '/api/finance/clients/:id',
  'invoices:create': '/api/finance/invoices',
  'invoices:update': '/api/finance/invoices/:id',
  'invoices:payment': '/api/finance/invoices/:id/payment',
  'invoices:cancel': '/api/finance/invoices/:id/cancel',
  'invoices:duplicate': '/api/finance/invoices/:id/duplicate',
  'recurring:create': '/api/finance/recurring',
  'recurring:update': '/api/finance/recurring/:id',
  'settings:update': '/api/finance/settings',
  'workbook:setup': '/api/finance/workbook/setup',
};

/** HTTP verb for each write action. Must mirror api/_lib/handler.ts routes. */
export const WRITE_METHODS: Record<string, 'POST' | 'PATCH' | 'DELETE'> = {
  'transactions:create': 'POST',
  'transactions:update': 'PATCH',
  'transactions:void': 'POST',
  'transactions:attach': 'POST',
  'transactions:detach': 'DELETE',
  'pending:create': 'POST',
  'pending:update': 'PATCH',
  'pending:mark-paid': 'POST',
  'pending:cancel': 'POST',
  'debts:create': 'POST',
  'debts:update': 'PATCH',
  'debts:payment': 'POST',
  'debts:close': 'POST',
  'budget:update': 'PATCH',
  'car-goal:update': 'PATCH',
  'clients:create': 'POST',
  'clients:update': 'PATCH',
  'invoices:create': 'POST',
  'invoices:update': 'PATCH',
  'invoices:payment': 'POST',
  'invoices:cancel': 'POST',
  'invoices:duplicate': 'POST',
  'recurring:create': 'POST',
  'recurring:update': 'PATCH',
  'settings:update': 'PATCH',
  'workbook:setup': 'POST',
};

const pathFor = (action: string, entityId?: string): string => {
  const template = WRITE_PATHS[action];
  if (!template) throw new FinanceApiError('invalid_action', `No gateway route for write action "${action}".`);
  return template.replace(':id', encodeURIComponent(String(entityId ?? '')));
};

type ErrorBody = { ok?: boolean; error?: { code?: string; message?: string; fieldErrors?: { path: string; message: string }[]; requestId?: string } };

/**
 * Talks ONLY to the server-side gateway. The browser holds no Apps Script URL
 * and no token — authentication is the httpOnly owner session cookie. The same
 * contract backs the Expo client and the MCP server, so there is exactly one
 * finance implementation.
 */
export function createGatewayTransport(config: TransportConfig = {}): Transport {
  const base = config.baseUrl ?? '';
  const timeoutMs = config.timeoutMs ?? 60_000;
  const doFetch = config.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  const buildUrl = (path: string, params?: Record<string, string | number | undefined>): string => {
    const applyParams = (url: URL): void => {
      for (const [key, value] of Object.entries(params ?? {})) {
        if (value !== undefined && value !== '') url.searchParams.set(key, String(value));
      }
    };

    if (base) {
      const absolute = /^https?:\/\//i.test(path) ? path : `${base}${path}`;
      const url = new URL(absolute, base);
      applyParams(url);
      return url.toString();
    }

    // No base URL means SAME-ORIGIN, which is the normal web deployment: the
    // gateway is served from the same host under /api.
    //
    // The path has to stay relative. Resolving it against a placeholder origin
    // and fetching the result would send the request to a host that does not
    // exist (`http://local.invalid/...` → ERR_NAME_NOT_RESOLVED), which is
    // indistinguishable from "the service is down" in the UI. The placeholder is
    // used only to parse and re-serialise the query string; it is never fetched.
    const parsed = new URL(path, 'http://local.invalid');
    applyParams(parsed);
    return `${parsed.pathname}${parsed.search}`;
  };

  const send = async (path: string, init: RequestInit, params?: Record<string, string | number | undefined>): Promise<unknown> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response: Response;
    try {
      response = await doFetch(buildUrl(path, params), {
        ...init,
        credentials: 'include',
        signal: controller.signal,
        cache: 'no-store',
      });
    } catch (cause) {
      if (cause instanceof Error && cause.name === 'AbortError') {
        throw new FinanceApiError('timeout', 'The finance service did not respond in time. Retry — a cold Sheet read can take a moment.');
      }
      throw new FinanceApiError('network', 'Cannot reach the finance service. Check your connection.');
    } finally {
      clearTimeout(timer);
    }

    const requestId = response.headers.get('x-request-id') ?? undefined;
    config.onRequestId?.(requestId);
    const stale = response.headers.get('x-finance-stale') === '1';

    let payload: unknown;
    const text = await response.text();
    try {
      payload = text ? JSON.parse(text) : {};
    } catch {
      throw new FinanceApiError('invalid_response', `The service returned a non-JSON response (HTTP ${response.status}).`, { status: response.status, requestId });
    }

    if (!response.ok) {
      const error = (payload as ErrorBody)?.error;
      throw FinanceApiError.fromWire(
        error ? { code: error.code as never, message: error.message ?? '', fieldErrors: error.fieldErrors, requestId: error.requestId ?? requestId } : undefined,
        response.status,
      );
    }
    if (stale) {
      throw new FinanceApiError('sheet_unavailable', 'The finance service returned stale cached data instead of a fresh Sheet read.', {
        status: 502,
        requestId,
      });
    }
    return payload;
  };

  return {
    baseUrl: base,
    read(segment, params) {
      return send(`/api/finance/${segment}`, { method: 'GET' }, params);
    },
    write(action, body) {
      const entityId = typeof body.id === 'string' ? body.id : undefined;
      return send(pathFor(action, entityId), {
        method: WRITE_METHODS[action] ?? 'POST',
        headers: { 'Content-Type': 'application/json', ...(body.idempotencyKey ? { 'Idempotency-Key': String(body.idempotencyKey) } : {}) },
        body: JSON.stringify(body),
      });
    },
  };
}
