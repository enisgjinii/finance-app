import { z } from 'zod';

/**
 * The single error vocabulary for the gateway, Apps Script, the web app and
 * MCP. Codes are stable strings; each maps to exactly one HTTP status. Messages
 * are written for a human operator and never contain amounts, tokens, notes or
 * stack traces.
 */
export const ErrorCodeSchema = z.enum([
  'auth_required',
  'auth_not_configured',
  'forbidden',
  'validation_failed',
  'not_found',
  'version_conflict',
  'duplicate_request',
  'sheet_mismatch',
  'sheet_unavailable',
  'config_missing',
  'upstream_timeout',
  'upload_too_large',
  'unsupported_file_type',
  'writes_disabled',
  'rate_limited',
  'method_not_allowed',
  'invalid_request',
  'invalid_action',
  'invalid_response',
  'internal',
]);

export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const ApiErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  /** Optional safe field-level detail (e.g. which input failed). */
  fieldErrors: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  requestId: z.string().optional(),
});

export type ApiError = z.infer<typeof ApiErrorSchema>;

/** Canonical code → HTTP status. Never derive status from the message. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  auth_required: 401,
  auth_not_configured: 503,
  forbidden: 403,
  validation_failed: 400,
  not_found: 404,
  version_conflict: 409,
  duplicate_request: 409,
  sheet_mismatch: 409,
  sheet_unavailable: 502,
  config_missing: 503,
  upstream_timeout: 504,
  upload_too_large: 413,
  unsupported_file_type: 415,
  writes_disabled: 503,
  rate_limited: 429,
  method_not_allowed: 405,
  invalid_request: 400,
  invalid_action: 400,
  invalid_response: 502,
  internal: 500,
};

/** Retryable errors: a later attempt may genuinely succeed. */
export const RETRYABLE_CODES = new Set<ErrorCode>([
  'sheet_unavailable',
  'upstream_timeout',
  'rate_limited',
  'internal',
]);

export const isRetryableCode = (code: string): boolean => (RETRYABLE_CODES as Set<string>).has(code);

export const ErrorResponseSchema = z.object({ ok: z.literal(false), error: ApiErrorSchema });
