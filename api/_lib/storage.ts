import { READ_ACTIONS, type WriteActionKey } from '@finance/validation';
import { callRead, callWrite, type WriteCall } from './apps-script.ts';
import type { GatewayConfig } from './config.ts';
import { ReadSnapshot, callSupabaseRead, callSupabaseWrite, probeSupabase, searchSupabase } from './supabase.ts';
import { GatewayError } from './types.ts';

export type FinanceSearchResult = {
  query: string;
  total: number;
  truncated: boolean;
  groups: { kind: string; items: Record<string, unknown>[] }[];
};

/**
 * The storage seam.
 *
 * `api/_lib/handler.ts` calls these three functions and never learns which
 * backend is in use, so one finance implementation serves web, mobile and MCP
 * and `FINANCE_DATA_BACKEND` is a deployment switch rather than a code path.
 *
 *   readFinance   one normalised read segment
 *   writeFinance  one validated mutation (idempotency included)
 *   probeFinance  health/diagnostics for the active backend
 */
export async function readFinance(
  segment: string,
  params: Record<string, string>,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
  snapshot?: ReadSnapshot,
): Promise<unknown> {
  if (config.dataBackend === 'supabase') return callSupabaseRead(segment, params, config, fetchImpl, snapshot);
  return callRead(READ_ACTIONS[segment], params, config, fetchImpl);
}

export async function writeFinance(
  call: WriteCall,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<{ entity: unknown; replayed: boolean }> {
  if (config.dataBackend === 'supabase') return callSupabaseWrite(call, config, fetchImpl);
  return callWrite(call, config, fetchImpl);
}

/**
 * Backend-native search, when the backend can filter in the database.
 *
 * Supabase answers this from the indexed `search_text` column. Apps Script has no
 * equivalent, so it returns undefined and the gateway falls back to filtering the
 * bounded read snapshots it already has — identical behaviour, unchanged.
 */
export async function searchFinance(
  query: string,
  limit: number,
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<FinanceSearchResult | undefined> {
  if (config.dataBackend !== 'supabase') return undefined;
  return searchSupabase(query, limit, config, fetchImpl);
}

const PROBE_ACTION = 'getForecastInput';

export async function probeFinance(
  config: GatewayConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<
  | { appsScript: { reachable: boolean; error?: string; outdated?: boolean; missingAction?: string } }
  | { supabase: { reachable: boolean; error?: string } }
> {
  if (config.dataBackend === 'supabase') return { supabase: await probeSupabase(config, fetchImpl) };
  if (!config.appsScriptUrl || !config.appsScriptToken) {
    return { appsScript: { reachable: false, error: 'APPS_SCRIPT_URL and APPS_SCRIPT_API_TOKEN are not set on the server.' } };
  }
  try {
    await callRead(PROBE_ACTION, {}, config, fetchImpl);
    return { appsScript: { reachable: true } };
  } catch (failure) {
    if (failure instanceof GatewayError && failure.code === 'invalid_action') {
      return { appsScript: { reachable: true, outdated: true, missingAction: PROBE_ACTION } };
    }
    return { appsScript: { reachable: false, error: failure instanceof Error ? failure.message : String(failure) } };
  }
}

export { ReadSnapshot };
export type { WriteCall, WriteActionKey };
