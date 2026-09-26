import { FinanceApiError } from '@finance/sheets-client';
import type { MessageKey } from '../i18n/en';

/**
 * Maps any thrown value to i18n message keys + the (technical, server-authored)
 * raw detail when it adds information. Every failure mode has a specific
 * message — no generic “Something went wrong”.
 */
export type DescribedError = {
  titleKey: MessageKey;
  detailKey?: MessageKey;
  hintKey?: MessageKey;
  rawDetail?: string;
};

export function describeError(error: unknown): DescribedError {
  if (error instanceof FinanceApiError) {
    switch (error.code) {
      case 'config_missing':
        return { titleKey: 'errors.configMissing.title', detailKey: 'errors.configMissing.detail', hintKey: 'errors.configMissing.hint' };
      case 'unauthorized':
        return { titleKey: 'errors.unauthorized.title', detailKey: 'errors.unauthorized.detail', hintKey: 'errors.unauthorized.hint' };
      case 'network':
        return { titleKey: 'errors.network.title', rawDetail: error.message, hintKey: 'errors.network.hint' };
      case 'timeout':
        return { titleKey: 'errors.timeout.title', rawDetail: error.message, hintKey: 'errors.timeout.hint' };
      case 'sheet_mismatch':
        return { titleKey: 'errors.sheetMismatch.title', rawDetail: error.message, hintKey: 'errors.sheetMismatch.hint' };
      case 'invalid_response':
        return { titleKey: 'errors.invalidResponse.title', rawDetail: error.message, hintKey: 'errors.invalidResponse.hint' };
      case 'writes_disabled':
        return { titleKey: 'errors.writesDisabled.title', detailKey: 'errors.writesDisabled.detail' };
      default:
        return { titleKey: 'errors.apiError.title', rawDetail: error.message };
    }
  }
  return { titleKey: 'errors.unexpected.title', rawDetail: error instanceof Error ? error.message : String(error) };
}
