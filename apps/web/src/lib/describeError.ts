import { FinanceApiError } from '@finance/sheets-client';

export type DescribedError = { title: string; detail: string; hint?: string };

/** Every failure mode gets a specific, actionable message. No generic "Something went wrong". */
export function describeError(error: unknown): DescribedError {
  if (error instanceof FinanceApiError) {
    switch (error.code) {
      case 'config_missing':
        return {
          title: 'Sheets mode is not configured',
          detail: 'apps/web/.env.local needs VITE_SHEETS_SCRIPT_URL and VITE_SHEETS_API_TOKEN.',
          hint: 'See docs/google-sheets-integration.md, step 7.',
        };
      case 'unauthorized':
        return {
          title: 'The Sheets API rejected the token',
          detail: 'VITE_SHEETS_API_TOKEN does not match the API_TOKEN Script Property.',
          hint: 'Re-copy the token from Apps Script → Project settings → Script Properties.',
        };
      case 'network':
        return {
          title: 'Cannot reach the Sheets API',
          detail: error.message,
          hint: 'Check the deployment URL and that the Web App is still deployed.',
        };
      case 'timeout':
        return {
          title: 'The Sheets API took too long',
          detail: error.message,
          hint: 'Large ledger reads can be slow on cold cache — retry once.',
        };
      case 'sheet_mismatch':
        return {
          title: 'The sheet layout changed',
          detail: error.message,
          hint: 'Update CONFIG.headers in google-apps-script/Config.gs to match the workbook.',
        };
      case 'invalid_response':
        return {
          title: 'The API returned an unexpected format',
          detail: error.message,
          hint: 'Confirm the Web App is deployed with appsscript.json from this repo.',
        };
      default:
        return { title: 'The Sheets API reported an error', detail: error.message };
    }
  }
  return {
    title: 'Unexpected client error',
    detail: error instanceof Error ? error.message : String(error),
  };
}
