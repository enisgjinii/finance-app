/**
 * The offline write-queue retry policy.
 *
 * This module is deliberately free of every native and I/O import — no
 * `expo-sqlite`, no `expo-secure-store`, no `fetch` — so the rules that decide
 * what happens to a queued financial write can be tested on a plain Node
 * runtime. The no-duplication guarantee lives or dies here, and it must not be
 * verifiable only on a device.
 */

/** What to do with one queued row once its send has resolved or thrown. */
export type DrainDecision =
  /** The gateway accepted it. Drop the row and invalidate the affected reads. */
  | 'sent'
  /** The gateway refused it permanently. Drop it and tell the user; do not loop. */
  | 'dropped'
  /** The device is offline, unauthorized, or dependency-limited. Stop so FIFO order is preserved. */
  | 'halt';

/**
 * Decide what happens to one queued write.
 *
 * @param errorCode `null` when the send succeeded, `'offline'` for a loss of
 * connectivity, otherwise the stable error code from the gateway.
 */
export function decideDrain(errorCode: string | null): DrainDecision {
  if (errorCode === null) return 'sent';
  if (errorCode === 'offline') return 'halt';
  if (errorCode === 'auth_required') return 'halt';
  if (errorCode === 'rate_limited' || errorCode === 'upstream_timeout' || errorCode === 'sheet_unavailable') return 'halt';
  // duplicate_request means the same key was reused for a different operation
  // or payload. That is a conflict to surface, not a successful replay.
  return 'dropped';
}

/**
 * Messages React Native's fetch actually produces when the request never
 * reached the server. Anything not on this list is treated as a real error and
 * surfaced, because quietly queueing a client-side bug would hide it forever.
 */
const OFFLINE_MESSAGES = /network|fetch|timeout|socket|econn|enotfound|dns|aborted|offline|unreachable/i;

/** Network-level failure, as opposed to a typed rejection from the gateway. */
export function isOfflineError(error: unknown, isTypedCode: (code: string) => boolean): boolean {
  // A typed code came back from the server, so the network was fine.
  if (isTypedCode(codeOf(error))) return false;
  if (error instanceof TypeError) return true;
  return error instanceof Error && OFFLINE_MESSAGES.test(error.message);
}

/** The stable error code on a typed API error, or `''` for anything else. */
function codeOf(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return '';
}
