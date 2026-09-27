/**
 * One canonical mapping from a validated domain object to a `finance_entities`
 * row.
 *
 * The gateway adapter and the one-time import script MUST project identically:
 * the import writes the columns the adapter later filters, orders and locks on
 * (search_text, sort_at, sync_version, position), so a divergence here would
 * silently reorder or unindex imported data.
 * `tests/gateway/import-projection.test.ts` asserts that the two callers agree.
 */

export type EntityKind =
  | 'transaction'
  | 'account'
  | 'pending'
  | 'debt'
  | 'budget'
  | 'car-goal'
  | 'client'
  | 'invoice'
  | 'recurring'
  | 'settings'
  | 'audit';

export type EntityRow = {
  kind: EntityKind;
  id: string;
  data: Record<string, unknown>;
  date?: string | null;
  month?: string | null;
  account?: string | null;
  category?: string | null;
  type?: string | null;
  scope?: string | null;
  currency?: string | null;
  status?: string | null;
  entity_type?: string | null;
  entity_id?: string | null;
  ref?: string | null;
  position?: number | null;
  search_text?: string;
  sort_at?: string;
  sync_version?: number;
  legacy?: boolean;
  created_at?: string;
  updated_at?: string;
};

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Documents that always live under one row id. */
export const SINGLETON_KINDS: EntityKind[] = ['budget', 'car-goal', 'settings'];

/** Trimmed text, or null for an absent value. */
export const text = (value: unknown): string | null => {
  const raw = value === null || value === undefined ? '' : String(value).trim();
  return raw === '' ? null : raw;
};

/** `YYYY-MM-DD` or a full ISO timestamp → a value Postgres can store. */
export const asTimestamp = (value: unknown): string | undefined => {
  const raw = text(value);
  if (!raw) return undefined;
  if (ISO_DATE.test(raw)) return `${raw}T12:00:00.000Z`;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed.toISOString();
};

/** The fields the indexed `search_text` column is built from, per kind. */
const SEARCH_FIELDS: Record<EntityKind, string[]> = {
  transaction: ['description', 'account', 'category', 'note', 'client', 'project'],
  account: ['name', 'type', 'source', 'notes'],
  pending: ['client', 'note', 'project', 'account'],
  debt: ['creditor', 'type', 'note'],
  budget: ['month'],
  'car-goal': [],
  client: ['name', 'company', 'email', 'phone', 'country', 'address', 'notes'],
  invoice: ['invoiceNumber', 'clientName', 'clientEmail', 'clientCompany', 'notes'],
  recurring: ['name', 'category', 'account', 'note'],
  settings: ['ownerName', 'businessName', 'businessEmail'],
  audit: ['entityType', 'entityId', 'action', 'actor', 'source', 'summary'],
};

export function searchText(kind: EntityKind, data: Record<string, unknown>): string {
  return SEARCH_FIELDS[kind]
    .map((key) => data[key])
    .filter((value) => value !== undefined && value !== null && value !== '')
    .join(' ')
    .toLowerCase();
}

/** The indexed sort key for a kind: its business date, else its last update. */
function dateValueOf(kind: EntityKind, data: Record<string, unknown>): string {
  if (kind === 'transaction') return String(data.date ?? '');
  if (kind === 'pending') return String(data.addedAt ?? '');
  if (kind === 'invoice') return String(data.issueDate ?? '');
  if (kind === 'debt') return String(data.dueDate ?? '');
  if (kind === 'recurring') return String(data.nextDueDate ?? '');
  return '';
}

/**
 * Map a validated domain object onto a storage row.
 *
 * `position` is only supplied by the importer: it records the source (Sheet) row
 * order, and a later write must never erase it — leaving it undefined is how a
 * write says "leave this column alone".
 */
export function projectRow(
  kind: EntityKind,
  data: Record<string, unknown>,
  options: { position?: number } = {},
): EntityRow {
  const dateValue = dateValueOf(kind, data);
  const sortRaw = String(data.updatedAt ?? data.createdAt ?? data.at ?? dateValue ?? '');
  const account = kind === 'account' ? String(data.name ?? '') : String(data.account ?? '');
  return {
    kind,
    id: SINGLETON_KINDS.includes(kind) ? 'singleton' : String(data.id ?? ''),
    data,
    date: ISO_DATE.test(dateValue) ? dateValue : null,
    month: kind === 'transaction' && ISO_DATE.test(dateValue) ? dateValue.slice(0, 7) : null,
    account: account || null,
    category: text(data.category),
    type: text(data.type),
    scope: text(data.scope),
    currency: text(data.currency),
    status: text(data.status) ?? 'active',
    entity_type: kind === 'audit' ? text(data.entityType) : null,
    entity_id: kind === 'audit' ? text(data.entityId) : null,
    ref: kind === 'invoice' ? text(data.invoiceNumber) : null,
    position: options.position,
    search_text: searchText(kind, data),
    sort_at: ISO_DATE.test(sortRaw) ? `${sortRaw}T12:00:00.000Z` : sortRaw || new Date().toISOString(),
    sync_version: Math.max(1, Math.trunc(Number(data.syncVersion ?? 1)) || 1),
    legacy: Boolean(data.legacy),
    created_at: asTimestamp(data.createdAt),
    updated_at: asTimestamp(data.updatedAt ?? data.at),
  };
}
