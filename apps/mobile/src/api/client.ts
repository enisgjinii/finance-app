/**
 * The mobile transport.
 *
 * It reuses `@finance/sheets-client` — the same Zod-validated client the web app
 * and MCP server use — instead of re-declaring the API surface. A hand-written
 * copy of every request body is how a mobile app ends up sending a field the
 * server rejects, or worse, a field it silently ignores.
 *
 * The only thing this file adds is cookie handling: React Native's `fetch` has no
 * cookie jar, so the httpOnly session cookie is read from the device keystore
 * and replayed on each request.
 */
import { createGatewayTransport, type TransportConfig } from '@finance/sheets-client';
import * as SecureStore from 'expo-secure-store';
import { API_CONFIG, apiUrl } from './config.ts';

/** Keystore key for the native bearer session issued by `/api/auth/session`. */
export const SESSION_STORE_KEY = 'finance.session.bearer';

/** 20s: a mobile network is slower, and the gateway fans out to Apps Script. */
const REQUEST_TIMEOUT_MS = 20_000;

export class MobileAuthError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'MobileAuthError';
    this.code = code;
  }
}

export type NativeSession = {
  token: string;
  purpose: 'native';
  expiresAt: number;
};

const isNativeSession = (value: unknown): value is NativeSession => {
  if (value === null || typeof value !== 'object') return false;
  const session = value as Partial<NativeSession>;
  return typeof session.token === 'string' && session.token.length > 0 && session.purpose === 'native' && typeof session.expiresAt === 'number';
};

const expired = (session: NativeSession, now = Date.now()): boolean => session.expiresAt <= now;

/** Persist the native bearer session so the next launch is still signed in. */
export const saveNativeSession = async (session: NativeSession): Promise<void> => {
  if (expired(session)) throw new MobileAuthError('session_expired', 'The gateway issued an expired native session.');
  await SecureStore.setItemAsync(SESSION_STORE_KEY, JSON.stringify(session), {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
};

export const readNativeSession = async (): Promise<NativeSession | null> => {
  try {
    const raw = await SecureStore.getItemAsync(SESSION_STORE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isNativeSession(parsed)) {
      await clearSessionCookie();
      return null;
    }
    if (expired(parsed)) {
      await clearSessionCookie();
      return null;
    }
    return parsed;
  } catch {
    // A locked or unavailable keystore must not crash the app; the request
    // simply goes out unauthenticated and the gateway answers 401.
    return null;
  }
};

export const readSessionCookie = async (): Promise<string | null> => (await readNativeSession())?.token ?? null;

export const clearSessionCookie = async (): Promise<void> => {
  try {
    await SecureStore.deleteItemAsync(SESSION_STORE_KEY);
  } catch {
    // Nothing to clear.
  }
};

/**
 * React Native exposes neither `credentials` nor a cookie jar, so the cookie is
 * injected by hand. Only the `name=value` pair is stored — never the `HttpOnly`,
 * `Secure` or `Path` attributes, which belong to the browser's cookie store.
 */
export function createMobileTransport(): TransportConfig {
  return {
    baseUrl: API_CONFIG.baseUrl,
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchImpl: async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      if (!API_CONFIG.configured) {
        throw new MobileAuthError('config_missing', API_CONFIG.problem ?? 'The API URL is not configured.');
      }
      const token = await readSessionCookie();
      const headers = new Headers(init.headers);
      if (token) headers.set('Authorization', `Bearer ${token}`);

      const response = await fetch(input, { ...init, headers, credentials: 'omit' });
      return response;
    },
  };
}

/** Absolute URL for a gateway path, or a clear failure when unconfigured. */
export function requireApiUrl(path: string): string {
  const url = apiUrl(path);
  if (!url) throw new MobileAuthError('config_missing', API_CONFIG.problem ?? 'The API URL is not configured.');
  return url;
}

/**
 * Mint an idempotency key for ONE user intent.
 *
 * A queued write stores this key with the row, so a replay after a crash cannot
 * create a second record. The web app has the identical helper; they must agree
 * on the format because the gateway validates it.
 */
export const newIdempotencyKey = (scope: string): string => {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${scope}:${random}`.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
};
