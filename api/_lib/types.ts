/** Pure request/response contract shared by the Vercel functions, the Vite dev
 * middleware and the MCP server. No framework types leak in here. */
export type GatewayRequest = {
  method: string;
  /** Full path, e.g. /api/finance/transactions */
  path: string;
  query: Record<string, string>;
  headers: Record<string, string>;
  /** Parsed JSON body (or undefined). */
  body?: unknown;
  /** Path parameters, already extracted by the router. */
  params?: Record<string, string>;
  /**
   * Set by the MCP adapter. `scopes` are the caller's granted scopes; a
   * request with no scopes is treated as a full owner request.
   */
  scopes?: string[];
  /** Set by the MCP adapter so the audit trail records the true caller. */
  actor?: string;
  source?: 'web' | 'mobile' | 'mcp' | 'recurring' | 'import';
};

export type GatewayResponse = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

export class GatewayError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fieldErrors: { path: string; message: string }[] | undefined;
  constructor(status: number, code: string, message: string, fieldErrors?: { path: string; message: string }[]) {
    super(message);
    this.status = status;
    this.code = code;
    this.fieldErrors = fieldErrors;
  }
}

export const gatewayError = (status: number, code: string, message: string, fieldErrors?: { path: string; message: string }[]): GatewayError =>
  new GatewayError(status, code, message, fieldErrors);
