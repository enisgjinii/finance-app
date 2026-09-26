import { handleGateway, type GatewayDeps } from './handler.ts';
import type { GatewayRequest, GatewayResponse } from './types.ts';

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

const MAX_BODY_BYTES = 1024 * 1024;

function readBody(req: VercelRequestLike): unknown {
  if (req.body === undefined || req.body === null) return undefined;
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body) > MAX_BODY_BYTES) return undefined;
    try {
      return JSON.parse(req.body);
    } catch {
      return undefined;
    }
  }
  // Vercel pre-parses JSON when the content type says so.
  if (typeof req.body === 'object') return req.body;
  const asBuffer = req.body as { type?: string; toString?: () => string } | undefined;
  if (typeof asBuffer?.toString === 'function' && typeof asBuffer.type === 'string') {
    const text = asBuffer.toString();
    if (Buffer.byteLength(text) > MAX_BODY_BYTES) return undefined;
    try {
      return JSON.parse(text);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function toGatewayRequest(req: VercelRequestLike): GatewayRequest {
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
  return { method: (req.method ?? 'GET').toUpperCase(), path, query, headers, body: readBody(req) };
}

function apply(response: GatewayResponse, res: VercelResponseLike): void {
  for (const [name, value] of Object.entries(response.headers ?? {})) res.setHeader(name, value);
  // No wildcard CORS: this API is same-origin / bearer-token only.
  res.setHeader('Cache-Control', 'no-store');
  res.status(response.status).send(response.body);
}

/** Shared by every api catch-all entry point. */
export function createVercelGatewayHandler(overrides: GatewayDeps = {}) {
  return async function handler(req: VercelRequestLike, res: VercelResponseLike): Promise<void> {
    try {
      apply(await handleGateway(toGatewayRequest(req), overrides), res);
    } catch {
      // A crash inside the adapter must still produce a safe JSON response.
      res.setHeader('Content-Type', 'application/json');
      res.status(500).send({ ok: false, error: { code: 'internal', message: 'Unexpected gateway error.' } });
    }
  };
}
