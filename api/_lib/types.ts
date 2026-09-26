/** Pure request/response contract shared by the Vercel functions and the Vite dev middleware. */
export type GatewayRequest = {
  method: string;
  /** Full path, e.g. /api/finance/transactions */
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  /** Parsed JSON body (or undefined). */
  body?: unknown;
};

export type GatewayResponse = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const gatewayError = (status: number, code: string, message: string): GatewayError =>
  new GatewayError(status, code, message);
