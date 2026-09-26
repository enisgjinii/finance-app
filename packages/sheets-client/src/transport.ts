import type { z } from 'zod';
import type { WriteActionKey } from '@finance/validation';

/**
 * Transport contract. The gateway's REST surface is the only wire format a
 * client ever sees: UI components never know an Apps Script action name, and
 * the Apps Script token lives exclusively in server env.
 */
export type Transport = {
  /** GET a cached read segment (`dashboard`, `transactions`, `forecast`, …). */
  read(segment: string, params?: Record<string, string | number | undefined>): Promise<unknown>;
  /** POST a mutation. `body.idempotencyKey` makes it safely retryable. */
  write(action: WriteActionKey, body: Record<string, unknown>): Promise<unknown>;
  /** Absolute base URL for the gateway; '' = same-origin `/api`. */
  readonly baseUrl?: string;
};

/** A Zod-like schema able to validate an unknown payload. */
export type Validator<T> = {
  parse: (value: unknown) => T;
  safeParse: (value: unknown) => { success: true; data: T } | { success: false; error: { issues: readonly unknown[] } };
};

export type TransportConfig = {
  /** Gateway origin; '' = same-origin (/api/...) — the normal web deployment. */
  baseUrl?: string;
  /** Request timeout in ms. */
  timeoutMs?: number;
  /** Injectable fetch, used by tests and the Node/MCP clients. */
  fetchImpl?: typeof fetch;
  /** Reports the latest request id, for support/debugging correlation. */
  onRequestId?: (requestId: string | undefined) => void;
};

export type { z };
