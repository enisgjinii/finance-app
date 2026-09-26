export type DataSource = 'mock' | 'sheets';

const raw = (import.meta.env.VITE_DATA_SOURCE ?? 'sheets').trim();

/** Production default is `sheets`; `mock` is only ever an explicit local choice. */
export const DATA_SOURCE: DataSource = raw === 'mock' ? 'mock' : 'sheets';

/** Same-origin `/api` by default; only set for a separately-hosted gateway (Expo/dev). */
export const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? '').trim();

/** Public Google OAuth client ID (safe in the bundle — it is not a secret). */
export const GOOGLE_CLIENT_ID = (import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '').trim();
