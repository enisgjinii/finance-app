import { createFinanceApi, createGatewayTransport, createMockTransport, type FinanceApi } from '@finance/sheets-client';
import { API_BASE_URL, DATA_SOURCE } from '../lib/env';

export const IS_MOCK = DATA_SOURCE === 'mock';

let api: FinanceApi | null = null;

/**
 * Single entry point to financial data. In sheets mode every call goes through
 * the server-side gateway (`/api/finance/*`); the browser holds no Apps Script
 * URL or token — only the httpOnly owner session cookie.
 */
export function getFinanceApi(): FinanceApi {
  if (!api) {
    const transport = IS_MOCK ? createMockTransport() : createGatewayTransport({ baseUrl: API_BASE_URL });
    api = createFinanceApi(transport);
  }
  return api;
}
