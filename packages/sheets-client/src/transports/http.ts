import { FinanceApiError } from '../errors.ts';
import type { Transport } from '../finance-api.ts';

export type SheetsTransportConfig = {
  /** Deployed Apps Script Web App execution URL. */
  scriptUrl: string;
  /** Shared API token; verified server-side against Script Properties. */
  apiToken: string;
  /** Optional request timeout in ms (default 20s). */
  timeoutMs?: number;
};

/**
 * Talks to the Apps Script Web App. POSTs are sent as text/plain so the
 * browser treats them as simple requests (Apps Script cannot answer CORS
 * preflight OPTIONS). The token rides in the JSON body, never in a header,
 * and the design leaves room to swap this for an OAuth-backed transport.
 */
export function createSheetsTransport(config: SheetsTransportConfig): Transport {
  if (!config.scriptUrl || !config.apiToken) {
    throw new FinanceApiError('config_missing', 'Sheets mode requires VITE_SHEETS_SCRIPT_URL and VITE_SHEETS_API_TOKEN.');
  }
  return {
    async request(action, params = {}) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 20_000);
      let response: Response;
      try {
        response = await fetch(config.scriptUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ token: config.apiToken, action, params }),
          signal: controller.signal,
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
      // Apps Script always returns 200 with JSON text; parse defensively.
      const text = await response.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new FinanceApiError(
          'invalid_response',
          'Sheets API returned a non-JSON response. The deployment may have been changed to an HTML output mode.',
        );
      }
    },
  };
}
