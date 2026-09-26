import { gatewayError } from './types.ts';
import type { GatewayConfig } from './config.ts';
import { ERROR_STATUS, ErrorCodeSchema, READ_ACTIONS, type WriteActionKey } from '@finance/validation';

export type FinanceSegment = keyof typeof READ_ACTIONS;


/** Cold Apps Script reads can exceed 35s; stay under the 60s function limit. */
const READ_TIMEOUT_MS = 55_000;
const WRITE_TIMEOUT_MS = 40_000;

/**
 * The ONLY place that knows the Apps Script URL and token.
 *
 * Reads and writes use POST JSON bodies. ContentService's 302 redirects are
 * followed as GET without resending the credential-bearing body.
 */
async function callAppsScript(
  action: string,
  params: Record<string, string>,
  config: GatewayConfig,
  method: 'POST',
  fetchImpl: typeof fetch = fetch,
  body?: unknown,
): Promise<unknown> {
  const base = new URL(config.appsScriptUrl);
  base.search = '';
  const url = base;
  // Authenticated reads and writes use the POST body; never put the token in a URL.

  const init: RequestInit = {
    method,
    redirect: 'follow',
    signal: AbortSignal.timeout(body ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS),
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
  };
  const safeParams = Object.fromEntries(Object.entries(params).filter(([key]) => !['action', 'token'].includes(key)));
  init.body = JSON.stringify({ ...(body as object), action, token: config.appsScriptToken, params: safeParams });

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

  if (!payload || typeof payload !== 'object' || !('ok' in payload) || typeof payload.ok !== 'boolean') {
    throw gatewayError(502, 'invalid_response', 'The Sheets API returned an invalid envelope.');
  }
  const envelope = payload as { ok: boolean; action?: string; data?: unknown; entity?: unknown; replayed?: boolean; error?: { code?: string; message?: string } };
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
    if (code === 'unauthorized') throw gatewayError(503, 'config_missing', 'The Sheets API rejected the server credentials.');
    const parsedCode = ErrorCodeSchema.safeParse(code);
    const safeCode = parsedCode.success ? parsedCode.data : 'internal';
    throw gatewayError(ERROR_STATUS[safeCode], safeCode, 'The Sheets API rejected the request.');
  }
  if (!response.ok) throw gatewayError(502, 'sheet_unavailable', `Sheets API responded with HTTP ${response.status}.`);
  if (!(body ? 'entity' in envelope : 'data' in envelope)) throw gatewayError(502, 'invalid_response', 'The Sheets API response is missing its payload.');
  return body ? { entity: envelope.entity, replayed: envelope.replayed === true } : envelope.data;
}

export const callRead = (
  action: string,
  params: Record<string, string>,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> => callAppsScript(action, params, config, 'POST', fetchImpl);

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
