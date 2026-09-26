import { handleGateway } from './handler.ts';
import type { GatewayRequest } from './types.ts';

/** Minimal structural types — avoids pulling @vercel/node into the repo. */
type VercelRequestLike = {
  method?: string;
  url?: string;
  headers?: Record<string, string | string[] | undefined>;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
};

type VercelResponseLike = {
  status(code: number): VercelResponseLike;
  setHeader(name: string, value: string | string[]): VercelResponseLike;
  send(body: unknown): void;
};

function toGatewayRequest(req: VercelRequestLike): GatewayRequest {
  const path = (req.url || '/').split('?')[0];
  const query: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.query ?? {})) {
    if (key === 'path' || value === undefined) continue;
    query[key] = Array.isArray(value) ? String(value[0] ?? '') : String(value);
  }
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(req.headers ?? {})) {
    headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
  }
  return { method: (req.method ?? 'GET').toUpperCase(), path, query, headers, body: req.body };
}

/** Shared by api/finance/[...path].ts and api/auth/[...path].ts. */
export function createVercelGatewayHandler() {
  return async function handler(req: VercelRequestLike, res: VercelResponseLike): Promise<void> {
    const response = await handleGateway(toGatewayRequest(req));
    for (const [name, value] of Object.entries(response.headers ?? {})) {
      res.setHeader(name, value);
    }
    res.status(response.status).send(response.body);
  };
}
