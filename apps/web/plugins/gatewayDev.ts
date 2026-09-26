import type { Plugin } from 'vite';
import { loadEnv } from 'vite';
import { resolve } from 'node:path';
import { handleGateway } from '../../../api/_lib/handler.ts';
import type { GatewayRequest } from '../../../api/_lib/types.ts';

/**
 * Dev parity: mounts the SAME api/_lib gateway handlers inside `vite dev`,
 * so local development exercises the production code paths (auth checks,
 * allowlist, Apps Script forwarding) without the Vercel CLI.
 *
 * Server env comes from the repo-root `.env` (never apps/web, never VITE_*).
 */
export function gatewayDev(): Plugin {
  return {
    name: 'finance-gateway-dev',
    config(_userConfig, env) {
      const rootEnv = loadEnv(env.mode, resolve(process.cwd(), '../..'), ['']);
      for (const [key, value] of Object.entries(rootEnv)) {
        if (process.env[key] === undefined) process.env[key] = value;
      }
      return {};
    },
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const pathname = (req.url || '/').split('?')[0];
        if (!pathname.startsWith('/api/finance/') && pathname !== '/api/auth/session') return next();

        const searchParams = new URL(req.url || '/', 'http://localhost');
        const query: Record<string, string> = {};
        searchParams.searchParams.forEach((value, key) => (query[key] = value));

        const headers: Record<string, string> = {};
        for (const [key, value] of Object.entries(req.headers)) {
          headers[key.toLowerCase()] = Array.isArray(value) ? value.join(', ') : String(value ?? '');
        }

        let body: unknown;
        if (req.method === 'POST' || req.method === 'DELETE') {
          const raw = await new Promise<string>((resolveBody, rejectBody) => {
            let text = '';
            req.on('data', (chunk: Buffer) => (text += chunk.toString()));
            req.on('end', () => resolveBody(text));
            req.on('error', rejectBody);
          });
          try {
            body = raw ? JSON.parse(raw) : undefined;
          } catch {
            body = undefined;
          }
        }

        const gatewayRequest: GatewayRequest = {
          method: (req.method ?? 'GET').toUpperCase(),
          path: pathname,
          query,
          headers,
          body,
        };
        const response = await handleGateway(gatewayRequest);

        res.statusCode = response.status;
        res.setHeader('Content-Type', 'application/json');
        for (const [name, value] of Object.entries(response.headers ?? {})) {
          res.setHeader(name, value);
        }
        res.end(JSON.stringify(response.body));
      });
    },
  };
}
