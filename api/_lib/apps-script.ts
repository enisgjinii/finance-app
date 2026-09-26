import { gatewayError } from './types.ts';
import type { GatewayConfig } from './config.ts';
import { READ_ACTIONS, type WriteActionKey } from '@finance/validation';

export type FinanceSegment = keyof typeof READ_ACTIONS;


/** Cold Apps Script reads can exceed 35s; stay under the 60s function limit. */
const READ_TIMEOUT_MS = 55_000;
const WRITE_TIMEOUT_MS = 40_000;

/**
 * The ONLY place that knows the Apps Script URL and token.
 *
 * Reads use GET (the ContentService 302 redirect is reliable for GET from any
 * HTTP client). Writes use POST with a JSON body, because a write must never be
 * a GET — a prefetch, a proxy retry or a browser address bar must not be able to
 * create a transaction. Neither URL nor token ever leaves the server.
 */
async function callAppsScript(
  action: string,
  params: Record<string, string>,
  config: GatewayConfig,
  method: 'GET' | 'POST',
  fetchImpl: typeof fetch = fetch,
  body?: unknown,
): Promise<unknown> {
  const base = new URL(config.appsScriptUrl);
  const url = method === 'GET' ? base : base;
  if (method === 'GET') {
    url.searchParams.set('action', action);
    url.searchParams.set('token', config.appsScriptToken);
    for (const [key, value] of Object.entries(params)) {
      if (key === 'action' || key === 'token') continue; // never overridable from the client
      url.searchParams.set(key, value);
    }
  }

  const init: RequestInit = {
    method,
    redirect: 'follow',
    signal: AbortSignal.timeout(method === 'GET' ? READ_TIMEOUT_MS : WRITE_TIMEOUT_MS),
    headers: { Accept: 'application/json', ...(method === 'POST' ? { 'Content-Type': 'application/json' } : {}) },
  };
  if (method === 'POST') {
    init.body = JSON.stringify({ action, token: config.appsScriptToken, params, ...(body as object) });
  }

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), init);
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : '';
    throw gatewayError(504, name === 'TimeoutError' ? 'upstream_timeout' : 'sheet_unavailable', 'The Sheets API did not respond in time.');
  }

  const text = await response.text();
  let payload: unknown;
  try {
    payload = text ? JSON.parse(text) : {};
  } catch {
    throw gatewayError(502, 'invalid_response', 'The Sheets API returned a non-JSON response.');
  }

  const envelope = payload as { ok?: boolean; action?: string; data?: unknown; entity?: unknown; replayed?: boolean; error?: { code?: string; message?: string } };
  if (envelope?.ok === false) {
    const code = String(envelope.error?.code ?? 'internal');
    if (code === 'invalid_action') {
      // A reachable Apps Script that does not know the action is not a network
      // problem: the DEPLOYMENT is older than this gateway. Saying so is the
      // difference between "check your connection" and "redeploy the script",
      // and the two have nothing in common.
      const action = String(envelope.action ?? 'the requested action');
      throw gatewayError(
        409,
        'invalid_action',
        `The deployed Apps Script does not support "${action}". Redeploy google-apps-script/ (Code.gs + Lib.gs) as a new version of the Web App.`,
      );
    }
    const status = code === 'not_found' ? 404 : code === 'validation_failed' || code === 'invalid_request' ? 400 : code === 'version_conflict' || code === 'duplicate_request' || code === 'sheet_mismatch' ? 409 : code === 'writes_disabled' ? 503 : code === 'upload_too_large' ? 413 : code === 'unsupported_file_type' ? 415 : code === 'upstream_timeout' ? 504 : code === 'sheet_unavailable' ? 502 : 500;
    throw gatewayError(status, code, envelope.error?.message ?? 'The Sheets API rejected the request.');
  }
  if (!response.ok) throw gatewayError(502, 'sheet_unavailable', `Sheets API responded with HTTP ${response.status}.`);
  return method === 'GET' ? envelope.data : { entity: envelope.entity, replayed: envelope.replayed === true };
}

export const callRead = (
  action: string,
  params: Record<string, string>,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> => callAppsScript(action, params, config, 'GET', fetchImpl);

export type WriteCall = {
  action: WriteActionKey;
  body: Record<string, unknown>;
  actor: string;
  source: string;
  requestId: string;
};

export const callWrite = (call: WriteCall, config: GatewayConfig, fetchImpl: typeof fetch = fetch): Promise<{ entity: unknown; replayed: boolean }> =>
  callAppsScript(call.action, {}, config, 'POST', fetchImpl, {
    ...call.body,
    actor: call.actor,
    source: call.source,
    requestId: call.requestId,
  }) as Promise<{ entity: unknown; replayed: boolean }>;
