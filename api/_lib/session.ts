import { createHmac, timingSafeEqual } from 'node:crypto';

export type SessionPayload = {
  /** Google `sub` claim, a dev marker, or an MCP client id. */
  sub: string;
  email: string;
  /** Epoch seconds. */
  exp: number;
  dev?: boolean;
  /** Only present on MCP-issued sessions: the scopes the bearer token holds. */
  scopes?: string[];
};

export const SESSION_COOKIE = 'finance_session';
export const SESSION_TTL_SECONDS = 12 * 60 * 60;

const b64url = (value: string): string => Buffer.from(value, 'utf8').toString('base64url');
const unb64url = (value: string): string => Buffer.from(value, 'base64url').toString('utf8');

const sign = (payload: string, secret: string): string =>
  createHmac('sha256', secret).update(payload).digest('hex');

export function createSessionToken(payload: SessionPayload, secret: string): string {
  const body = b64url(JSON.stringify(payload));
  return `${body}.${sign(body, secret)}`;
}

export function verifySessionToken(token: string, secret: string, now: number = Date.now()): SessionPayload | null {
  const [body, signature] = String(token ?? '').split('.');
  if (!body || !signature) return null;
  const expected = sign(body, secret);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(signature, 'utf8');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(unb64url(body)) as SessionPayload;
    if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) return null;
    if (typeof payload.email !== 'string' || typeof payload.sub !== 'string') return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=') || undefined;
  }
  return undefined;
}

/** Set-Cookie header value; `maxAge=0` clears the session. */
export function sessionCookie(token: string, options: { secure: boolean; maxAge?: number }): string {
  const maxAge = options.maxAge ?? SESSION_TTL_SECONDS;
  return [
    `${SESSION_COOKIE}=${token}`,
    `Path=/`,
    `HttpOnly`,
    `SameSite=Lax`,
    `Max-Age=${maxAge}`,
    options.secure ? 'Secure' : '',
  ]
    .filter(Boolean)
    .join('; ');
}
