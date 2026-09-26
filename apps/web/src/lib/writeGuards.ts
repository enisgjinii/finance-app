export type VersionedEntity = {
  syncVersion?: number;
};

export type WriteGuard = {
  expectedSyncVersion?: number;
};

export const versionGuard = (entity: VersionedEntity | null | undefined): WriteGuard =>
  typeof entity?.syncVersion === 'number' ? { expectedSyncVersion: entity.syncVersion } : {};

/**
 * Mint an idempotency key for ONE user intent.
 *
 * A financial write is never auto-retried, so a double-click or a manual retry
 * of the same submission must reuse one key. Components reset the key only
 * after success or when the user starts a different intent.
 */
export const newIdempotencyKey = (scope: string): string => {
  const random = globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  return `${scope}:${random}`.replace(/[^A-Za-z0-9._:-]/g, '').slice(0, 128);
};

export type IntentKeyStore = Record<string, string>;

export const stableIntentKey = (store: IntentKeyStore, scope: string, id: string): string => {
  const key = `${scope}:${id}`;
  store[key] ??= newIdempotencyKey(scope);
  return store[key];
};

export const resetIntentKey = (store: IntentKeyStore, scope: string, id: string): void => {
  delete store[`${scope}:${id}`];
};
