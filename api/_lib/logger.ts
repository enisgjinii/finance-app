/**
 * Privacy-preserving structured logging.
 *
 * Log fields are limited to: request id, method, route, operation, status,
 * duration, and a generic error code. Never amounts, descriptions, notes,
 * invoice content, tokens, cookies, IBAN/SWIFT or uploaded content.
 */
export type LogFields = {
  requestId: string;
  method: string;
  route: string;
  operation?: string;
  status: number;
  durationMs: number;
  code?: string;
  source?: string;
  stale?: boolean;
  replayed?: boolean;
};

export type Logger = (fields: LogFields) => void;

const ALLOWED = new Set(['requestId', 'method', 'route', 'operation', 'status', 'durationMs', 'code', 'source', 'stale', 'replayed']);

/** Anything outside the allowlist is dropped rather than logged. */
const project = (fields: LogFields): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of ALLOWED) {
    if (fields[key as keyof LogFields] !== undefined) out[key] = fields[key as keyof LogFields];
  }
  return out;
};

/** JSON lines are greppable in Vercel and safe to ship to any log sink. */
export const jsonLogger: Logger = (fields) => {
  console.log(JSON.stringify({ ts: new Date().toISOString(), ...project(fields) }));
};

/** Silent logger for tests. */
export const silentLogger: Logger = () => undefined;

/**
 * Collapse a raw path into a low-cardinality route. Entity ids are replaced so
 * a log line can never identify a specific transaction or invoice.
 */
export const routeOf = (path: string): string =>
  path
    .replace(/\/+$/, '')
    .split('/')
    .map((segment) => {
      if (!segment) return segment;
      if (/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(segment)) return ':id';
      if (/^(tx|inv|pending|debt|client|rec|aud)_[A-Za-z0-9]{6,}$/.test(segment)) return ':id';
      if (/^legacy_[0-9a-f]{16,}$/.test(segment)) return ':id';
      if (/^\d+$/.test(segment)) return ':n';
      return segment;
    })
    .join('/') || '/';
