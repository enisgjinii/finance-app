import { FinanceApiError } from '@finance/sheets-client';
import type { MessageKey } from '../i18n/en';

/**
 * Maps any thrown value to i18n message keys plus the safe, server-authored
 * detail. Every failure mode has a specific message — no generic "something
 * went wrong", and never a stack trace.
 */
export type DescribedError = {
  titleKey: MessageKey;
  detailKey?: MessageKey;
  hintKey?: MessageKey;
  /** Safe text from the server, e.g. a field error or the request id. */
  rawDetail?: string;
  /** Stable error code, for diagnostics. */
  code?: string;
  /** True when retrying could plausibly succeed. */
  retryable?: boolean;
  /** Correlates a failure with the gateway log line. */
  requestId?: string;
};

const KEY_MAP: Record<string, DescribedError> = {
  auth_required: { titleKey: 'errors.unauthorized.title', detailKey: 'errors.unauthorized.detail', hintKey: 'errors.unauthorized.hint' },
  auth_not_configured: { titleKey: 'errors.configMissing.title', detailKey: 'errors.configMissing.auth', hintKey: 'errors.configMissing.hint' },
  forbidden: { titleKey: 'errors.forbidden.title', detailKey: 'errors.forbidden.detail' },
  validation_failed: { titleKey: 'errors.validation.title' },
  not_found: { titleKey: 'errors.notFound.title' },
  version_conflict: { titleKey: 'errors.versionConflict.title', detailKey: 'errors.versionConflict.detail' },
  duplicate_request: { titleKey: 'errors.duplicate.title', detailKey: 'errors.duplicate.detail' },
  sheet_mismatch: { titleKey: 'errors.sheetMismatch.title', hintKey: 'errors.sheetMismatch.hint' },
  sheet_unavailable: { titleKey: 'errors.sheetUnavailable.title', hintKey: 'errors.sheetUnavailable.hint' },
  config_missing: { titleKey: 'errors.configMissing.title', detailKey: 'errors.configMissing.detail', hintKey: 'errors.configMissing.hint' },
  upstream_timeout: { titleKey: 'errors.timeout.title', hintKey: 'errors.timeout.hint' },
  upload_too_large: { titleKey: 'errors.uploadTooLarge.title' },
  unsupported_file_type: { titleKey: 'errors.unsupportedFile.title', detailKey: 'errors.unsupportedFile.detail' },
  writes_disabled: { titleKey: 'errors.writesDisabled.title', detailKey: 'errors.writesDisabled.detail' },
  rate_limited: { titleKey: 'errors.rateLimited.title', hintKey: 'errors.rateLimited.hint' },
  method_not_allowed: { titleKey: 'errors.methodNotAllowed.title' },
  invalid_request: { titleKey: 'errors.validation.title' },
  // A reachable Apps Script that rejects the action means the Web App
  // deployment predates this gateway. That is a redeploy task, not a network one.
  invalid_action: { titleKey: 'errors.deploymentOutdated.title', detailKey: 'errors.deploymentOutdated.detail', hintKey: 'errors.deploymentOutdated.hint' },
  invalid_response: { titleKey: 'errors.invalidResponse.title', hintKey: 'errors.invalidResponse.hint' },
  internal: { titleKey: 'errors.unexpected.title' },
  network: { titleKey: 'errors.network.title', hintKey: 'errors.network.hint' },
  timeout: { titleKey: 'errors.timeout.title', hintKey: 'errors.timeout.hint' },
};

export function describeError(error: unknown): DescribedError {
  if (error instanceof FinanceApiError) {
    const base = KEY_MAP[error.code] ?? { titleKey: 'errors.unexpected.title' as MessageKey };
    const fields = error.fieldErrors?.length ? error.fieldErrors.map((f) => `${f.path}: ${f.message}`).join(' · ') : undefined;
    return {
      ...base,
      code: error.code,
      retryable: error.retryable,
      requestId: error.requestId,
      rawDetail: fields ?? (base.rawDetail ? undefined : safeDetail(error.message)),
    };
  }
  return { titleKey: 'errors.unexpected.title', rawDetail: safeDetail(error instanceof Error ? error.message : String(error)) };
}

/** Client-side messages are written for users, but never shown raw as a title. */
const safeDetail = (message: string): string | undefined => {
  const text = message.trim();
  if (!text || text.length > 300) return undefined;
  // Never surface anything that looks like a credential or a stack frame.
  if (/stack|\bat \w+ \(|:\d+:\d+/.test(text)) return undefined;
  return text;
};
