import { createFinanceApi, createMockTransport, createSheetsTransport, type FinanceApi } from '@finance/sheets-client';
import { DATA_SOURCE, SHEETS_API_TOKEN, SHEETS_SCRIPT_URL } from '../lib/env';

export const IS_MOCK = DATA_SOURCE === 'mock';

let api: FinanceApi | null = null;

/**
 * Single entry point to financial data. Built lazily so a missing
 * VITE_SHEETS_SCRIPT_URL surfaces as a proper query error state instead of
 * crashing the app at import time.
 */
export function getFinanceApi(): FinanceApi {
  if (!api) {
    const transport = IS_MOCK
      ? createMockTransport()
      : createSheetsTransport({ scriptUrl: SHEETS_SCRIPT_URL, apiToken: SHEETS_API_TOKEN });
    api = createFinanceApi(transport);
  }
  return api;
}
