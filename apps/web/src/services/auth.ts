import { API_BASE_URL } from '../lib/env';

export type SessionInfo = {
  authenticated: boolean;
  email?: string;
  mode?: 'session' | 'dev';
  authConfigured?: boolean;
};

export class AuthApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

const url = (path: string): string => `${API_BASE_URL}${path}`;

async function parse(response: Response): Promise<SessionInfo & { error?: { code?: string; message?: string } }> {
  let payload: (SessionInfo & { error?: { code?: string; message?: string } }) | null = null;
  try {
    payload = await response.json();
  } catch {
    /* non-JSON error page */
  }
  if (!response.ok) {
    throw new AuthApiError(payload?.error?.code ?? 'network', payload?.error?.message ?? `HTTP ${response.status}`);
  }
  return payload ?? { authenticated: false };
}

export const fetchSession = (): Promise<SessionInfo> =>
  fetch(url('/api/auth/session'), { credentials: 'include', cache: 'no-store' }).then(parse);

/** Exchanges a Google ID token (GIS credential) for the httpOnly owner session cookie. */
export const loginWithCredential = (credential: string): Promise<SessionInfo> =>
  fetch(url('/api/auth/session'), {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ credential }),
  }).then(parse);

export const signOut = (): Promise<unknown> =>
  fetch(url('/api/auth/session'), { method: 'DELETE', credentials: 'include' }).then(parse);
