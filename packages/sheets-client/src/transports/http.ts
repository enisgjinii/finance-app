import { FinanceApiError } from '../errors.ts';
import type { Transport } from '../finance-api.ts';

export type GatewayTransportConfig = {
  /** Gateway origin; '' = same-origin (/api/...) — the normal web deployment. */
  baseUrl?: string;
  /** Request timeout in ms (default 60s — must exceed the gateway's 55s upstream budget). */
  timeoutMs?: number;
};

/** Internal action names → gateway path segments (public API of the gateway). */
const ACTION_SEGMENTS: Record<string, string> = {
  getDashboard: 'dashboard',
  getTransactions: 'transactions',
  getAccounts: 'accounts',
  getPendingPayments: 'pending',
  getDebts: 'debts',
  getBudget: 'budget',
  getCarGoal: 'car-goal',
  getAnalyticsSummary: 'analytics',
};

/**
 * Talks ONLY to the server-side gateway (`/api/finance/*`). The browser holds
 * no Apps Script URL and no token — authentication is the httpOnly session
 * cookie the server sets after Google Sign-In. The same contract is what the
 * future Expo client will consume.
 */
export function createGatewayTransport(config: GatewayTransportConfig = {}): Transport {
  return {
    async request(action, params = {}) {
      const segment = ACTION_SEGMENTS[action];
      if (!segment) throw new FinanceApiError('invalid_response', `No gateway route for action "${action}".`);

      const base = config.baseUrl ?? '';
      const url = new URL(`${base}/api/finance/${segment}`, base ? undefined : window.location.origin);
      for (const [key, value] of Object.entries(params)) url.searchParams.set(key, String(value));

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 60_000);
      let response: Response;
      try {
        response = await fetch(url.toString(), { method: 'GET', credentials: 'include', signal: controller.signal, cache: 'no-store' });
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') {
          throw new FinanceApiError('timeout', 'The finance gateway did not respond in time. Retry — cold Sheet reads can take a moment.');
        }
        throw new FinanceApiError('network', 'Cannot reach the finance gateway. Check your connection.');
      } finally {
        clearTimeout(timer);
      }

      let payload: unknown;
      try {
        payload = JSON.parse(await response.text());
      } catch {
        throw new FinanceApiError('invalid_response', `The gateway returned a non-JSON response (HTTP ${response.status}).`);
      }

      if (!response.ok) {
        const error = (payload as { ok?: boolean; error?: { code?: string; message?: string } })?.error;
        const code = error?.code ?? 'network';
        const mapped =
          code === 'auth_required' || code === 'auth_not_configured'
            ? 'unauthorized'
            : code === 'sheet_mismatch'
              ? 'sheet_mismatch'
              : code === 'config_missing'
                ? 'config_missing'
                : code === 'timeout'
                  ? 'timeout'
                  : code === 'writes_disabled'
                    ? 'writes_disabled'
                    : 'unknown';
        throw new FinanceApiError(mapped, error?.message ?? `Gateway responded with HTTP ${response.status}.`);
      }
      return payload;
    },
  };
}
