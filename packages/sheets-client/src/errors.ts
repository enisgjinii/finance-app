import { ERROR_STATUS, isRetryableCode, type ApiError, type ErrorCode } from '@finance/validation';

/** Error surfaced to every client (web, mobile, MCP). Codes are stable. */
export type FinanceApiErrorCode = ErrorCode | 'network' | 'timeout';

const CLIENT_ONLY_CODES = new Set<FinanceApiErrorCode>(['network', 'timeout']);

export class FinanceApiError extends Error {
  readonly code: FinanceApiErrorCode;
  /** HTTP status the gateway reported, when there was one. */
  readonly status: number | undefined;
  /** Safe, field-level detail from the server (never raw stack traces). */
  readonly fieldErrors: { path: string; message: string }[] | undefined;
  readonly requestId: string | undefined;
  readonly retryable: boolean;

  constructor(
    code: FinanceApiErrorCode,
    message: string,
    options: { status?: number; fieldErrors?: { path: string; message: string }[]; requestId?: string } = {},
  ) {
    super(message);
    this.name = 'FinanceApiError';
    this.code = code;
    this.status = options.status;
    this.fieldErrors = options.fieldErrors;
    this.requestId = options.requestId;
    this.retryable = CLIENT_ONLY_CODES.has(code) || isRetryableCode(code);
  }

  /** Build from a gateway error body, keeping only safe fields. */
  static fromWire(error: ApiError | undefined, fallbackStatus?: number): FinanceApiError {
    const code = (error?.code ?? 'internal') as FinanceApiErrorCode;
    // `network` / `timeout` are client-only codes with no canonical status.
    const canonical = (code in ERROR_STATUS ? ERROR_STATUS[code as ErrorCode] : undefined) ?? fallbackStatus;
    return new FinanceApiError(code, error?.message ?? 'The finance service returned an error.', {
      status: canonical,
      fieldErrors: error?.fieldErrors,
      requestId: error?.requestId,
    });
  }
}

export const isFinanceApiError = (value: unknown): value is FinanceApiError => value instanceof FinanceApiError;
