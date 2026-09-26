/** Error surfaced to the UI layer. Codes are stable so pages can render specific states. */
export type FinanceApiErrorCode =
  | 'unauthorized'
  | 'network'
  | 'timeout'
  | 'invalid_response'
  | 'sheet_mismatch'
  | 'config_missing'
  | 'writes_disabled'
  | 'unknown';

export class FinanceApiError extends Error {
  readonly code: FinanceApiErrorCode;
  constructor(code: FinanceApiErrorCode, message: string) {
    super(message);
    this.name = 'FinanceApiError';
    this.code = code;
  }
}
