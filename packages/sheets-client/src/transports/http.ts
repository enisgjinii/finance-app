import { FinanceApiError } from '../errors.ts';
import type { Transport } from '../finance-api.ts';

export type SheetsTransportConfig = {
  /** Deployed Apps Script Web App execution URL. */
  scriptUrl: string;
  /** Shared V1 access token; verified server-side against Script Properties. */
  apiToken: string;
  /** Optional request timeout in ms (default 35s — cold Apps Script ledger reads can exceed 20s). */
  timeoutMs?: number;
};

/**
 * Read-only Apps Script transport.
 *
 * Apps Script ContentService responses redirect to script.googleusercontent.com.
 * GET is deliberately used for the current read-only phase because that redirect
 * is reliable from browser fetches and carries permissive CORS headers. Mutations
 * will use a separate authenticated write transport in the next phase.
 */
export function createSheetsTransport(config: SheetsTransportConfig): Transport {
  if (!config.scriptUrl || !config.apiToken) {
    throw new FinanceApiError('config_missing', 'Sheets mode requires VITE_SHEETS_SCRIPT_URL and VITE_SHEETS_API_TOKEN.');
  }

  return {
    async request(action, params = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 35_000);
      let response: Response;

      try {
        const url = new URL(config.scriptUrl);
        url.searchParams.set('action', action);
        url.searchParams.set('token', config.apiToken);
        for (const [key, value] of Object.entries(params)) {
          url.searchParams.set(key, String(value));
        }

        response = await fetch(url.toString(), {
          method: 'GET',
          signal: controller.signal,
          redirect: 'follow',
          cache: 'no-store',
        });
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') {
          throw new FinanceApiError('timeout', 'The Google Sheet did not respond in time. Check your connection and retry.');
        }
        throw new FinanceApiError('network', 'Cannot reach the Sheets API. Check the deployment URL and your network.');
      } finally {
        clearTimeout(timer);
      }

      if (!response.ok) {
        throw new FinanceApiError('network', `Sheets API responded with HTTP ${response.status}.`);
      }

      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new FinanceApiError(
          'invalid_response',
          'Sheets API returned a non-JSON response. Check the Apps Script deployment and access settings.',
        );
      }
    },
  };
}
