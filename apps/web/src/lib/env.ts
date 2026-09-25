export type DataSource = 'mock' | 'sheets';

const raw = (import.meta.env.VITE_DATA_SOURCE ?? 'sheets').trim();

/** Production default is `sheets`; `mock` is only ever an explicit local choice. */
export const DATA_SOURCE: DataSource = raw === 'mock' ? 'mock' : 'sheets';

export const SHEETS_SCRIPT_URL = import.meta.env.VITE_SHEETS_SCRIPT_URL ?? '';
export const SHEETS_API_TOKEN = import.meta.env.VITE_SHEETS_API_TOKEN ?? '';
