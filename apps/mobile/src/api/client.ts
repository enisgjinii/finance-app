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

/** Keystore key for the session cookie issued by `/api/auth/session`. */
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

/** Persist the session cookie so the next launch is still signed in. */
export const saveSessionCookie = async (cookie: string): Promise<void> => {
  await SecureStore.setItemAsync(SESSION_STORE_KEY, cookie, {
    keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  });
};

export const readSessionCookie = async (): Promise<string | null> => {
  try {
    return await SecureStore.getItemAsync(SESSION_STORE_KEY);
  } catch {
    // A locked or unavailable keystore must not crash the app; the request
    // simply goes out unauthenticated and the gateway answers 401.
    return null;
  }
};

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
const cookiePair = (setCookie: string): string => setCookie.split(';')[0]?.trim() ?? '';

export function createMobileTransport(): TransportConfig {
  return {
    baseUrl: API_CONFIG.baseUrl,
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchImpl: async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
      if (!API_CONFIG.configured) {
        throw new MobileAuthError('config_missing', API_CONFIG.problem ?? 'The API URL is not configured.');
      }
      const cookie = await readSessionCookie();
      const headers = new Headers(init.headers);
      if (cookie) headers.set('Authorization', `Bearer ${cookie}`);

      const response = await fetch(input, { ...init, headers, credentials: 'omit' });

      const setCookie = response.headers.get('set-cookie');
      if (setCookie) {
        const pair = cookiePair(setCookie);
        if (pair) await saveSessionCookie(pair);
      }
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
