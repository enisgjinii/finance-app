/**
 * Mobile environment configuration.
 *
 * Only `EXPO_PUBLIC_*` values are inlined into the shipped bundle, so only a
 * public API base URL may be configured here. There is deliberately **no**
 * client-side bypass token: the gateway owns authentication (an httpOnly session
 * cookie issued after a Google credential exchange), and a token compiled into
 * an app binary is readable by anyone who installs it.
 */

/** Public runtime configuration values. */
const RAW_API_BASE_URL = process.env.EXPO_PUBLIC_FINANCE_API_URL ?? '';
const RAW_GOOGLE_WEB_CLIENT_ID = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';

/** Trailing slashes would produce `//api/...` paths. */
const normalizeBase = (value: string): string => value.trim().replace(/\/+$/, '');

const isHttps = (value: string): boolean => /^https:\/\//i.test(value);
/** Metro on a device or simulator needs a LAN address, so plain http is allowed in dev only. */
const isLoopbackOrLocal = (value: string): boolean => /^http:\/\/(localhost|127\.0\.0\.1|10\.0\.2\.2)(:\d+)?/i.test(value);
const isDev = (): boolean => process.env.NODE_ENV !== 'production';

export type ApiConfig = {
  /** Absolute origin of the deployed gateway, with no trailing slash. */
  baseUrl: string;
  /** True when the base URL is usable for this build. */
  configured: boolean;
  /** Why it is not usable, or `null` when it is. */
  problem: string | null;
};

export type GoogleConfig = {
  /** OAuth web client ID. Native Google Sign-In returns an ID token for this audience. */
  webClientId: string;
  configured: boolean;
  problem: string | null;
};

/**
 * Validate instead of throwing: a missing variable must render a setup screen,
 * not crash the app on launch with a stack trace the owner cannot act on.
 */
function inspect(value: string): ApiConfig {
  const baseUrl = normalizeBase(value);
  if (!baseUrl) {
    return {
      baseUrl: '',
      configured: false,
      problem: 'EXPO_PUBLIC_FINANCE_API_URL is not set. Add it to apps/mobile/.env with your deployed gateway URL.',
    };
  }
  try {
    // Constructed only to see whether it throws.
    URL.parse(baseUrl);
  } catch {
    return { baseUrl, configured: false, problem: `EXPO_PUBLIC_FINANCE_API_URL is not a valid URL: "${baseUrl}".` };
  }
  if (!isHttps(baseUrl) && !(isDev() && isLoopbackOrLocal(baseUrl))) {
    return {
      baseUrl,
      configured: false,
      problem: 'The gateway URL must use https. Plain http is only allowed for localhost during development.',
    };
  }
  return { baseUrl, configured: true, problem: null };
}

export const API_CONFIG: ApiConfig = inspect(RAW_API_BASE_URL);

function inspectGoogle(value: string): GoogleConfig {
  const webClientId = value.trim();
  if (!webClientId) {
    return {
      webClientId: '',
      configured: false,
      problem: 'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID is not set. Add the Google OAuth web client ID used as the native ID-token audience.',
    };
  }
  if (!/^[A-Za-z0-9._-]+\.apps\.googleusercontent\.com$/.test(webClientId)) {
    return {
      webClientId,
      configured: false,
      problem: 'EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID must be a Google OAuth web client ID ending in .apps.googleusercontent.com.',
    };
  }
  return { webClientId, configured: true, problem: null };
}

export const GOOGLE_CONFIG: GoogleConfig = inspectGoogle(RAW_GOOGLE_WEB_CLIENT_ID);

/** Absolute URL for a gateway path, or `null` when the app is not configured. */
export function apiUrl(path: string): string | null {
  if (!API_CONFIG.configured) return null;
  return `${API_CONFIG.baseUrl}${path.startsWith('/') ? path : `/${path}`}`;
}

export const IS_DEV_BUILD = isDev();
