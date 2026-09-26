import { gatewayError } from './types.ts';
import type { GatewayConfig } from './config.ts';

/** The eight read-only actions exposed by the deployed Code.gs router. */
export const READ_ACTIONS = {
  dashboard: 'getDashboard',
  transactions: 'getTransactions',
  accounts: 'getAccounts',
  pending: 'getPendingPayments',
  debts: 'getDebts',
  budget: 'getBudget',
  'car-goal': 'getCarGoal',
  analytics: 'getAnalyticsSummary',
} as const;

export type FinanceSegment = keyof typeof READ_ACTIONS;

// Cold Apps Script reads can exceed 35s; stay under the 60s function limit.
const TIMEOUT_MS = 55_000;

/**
 * Server-side call to the (unchanged) Apps Script Web App. GET is used for
 * the read-only phase because the ContentService 302 redirect is reliable
 * for GET from any HTTP client. The token never leaves the server.
 */
export async function callAppsScript(
  action: string,
  params: Record<string, string>,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<unknown> {
  const url = new URL(config.appsScriptUrl);
  url.searchParams.set('action', action);
  url.searchParams.set('token', config.appsScriptToken);
  for (const [key, value] of Object.entries(params)) {
    if (key === 'action' || key === 'token') continue; // never overridable from the client
    url.searchParams.set(key, value);
  }

  let response: Response;
  try {
    response = await fetchImpl(url.toString(), {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { Accept: 'application/json' },
    });
  } catch (cause) {
    const name = cause instanceof Error ? cause.name : '';
    throw gatewayError(504, name === 'TimeoutError' ? 'timeout' : 'sheet_unavailable', 'The Sheets API did not respond in time.');
  }
  if (!response.ok) throw gatewayError(502, 'sheet_unavailable', `Sheets API responded with HTTP ${response.status}.`);

  const text = await response.text();
  try {
    return JSON.parse(text);
  } catch {
    throw gatewayError(502, 'invalid_response', 'Sheets API returned a non-JSON response.');
  }
}
