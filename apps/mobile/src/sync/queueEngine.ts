import { isFinanceApiError } from '@finance/sheets-client';
import { isOfflineError, type DrainDecision } from './drain.ts';
import type { QueuedRow } from '../storage/queue.ts';

export type PendingWrite = {
  action: string;
  /** Dotted path on the client, e.g. `transactions.update`. */
  call: string;
  /** Positional arguments, JSON-safe. */
  args: unknown[];
  body: Record<string, unknown>;
};

export type QueueableWrite = PendingWrite & {
  body: Record<string, unknown> & { idempotencyKey: string };
};

export type QueueEngineDeps<T = unknown> = {
  configured: boolean;
  makeKey: () => string;
  enqueue: (entry: QueueableWrite) => Promise<void>;
  send: (write: QueueableWrite) => Promise<T>;
  isConnectivityFailure: (error: unknown) => boolean;
};

export type DrainEngineDeps = {
  send: (item: QueuedRow) => Promise<unknown>;
  decide: (code: string | null) => DrainDecision;
  markAttempt: (id: number) => Promise<void>;
  markFailed: (id: number, error: string) => Promise<void>;
  remove: (id: number) => Promise<void>;
  invalidate: (action: string) => Promise<void>;
  isConnectivityFailure: (error: unknown) => boolean;
};

export const withIdempotency = (write: PendingWrite, makeKey: () => string): QueueableWrite => {
  const existing = typeof write.body.idempotencyKey === 'string' && write.body.idempotencyKey ? write.body.idempotencyKey : makeKey();
  const body = { ...write.body, idempotencyKey: existing };
  return { ...write, body, args: injectBodyIntoArgs(write.args, body) };
};

export const injectBodyIntoArgs = (args: unknown[], body: Record<string, unknown>): unknown[] => {
  if (args.length === 0) return [body];
  const next = [...args];
  const lastIndex = next.length - 1;
  const last = next[lastIndex];
  if (last !== null && typeof last === 'object' && !Array.isArray(last)) {
    next[lastIndex] = { ...(last as Record<string, unknown>), ...body };
  } else {
    next.push(body);
  }
  return next;
};

export async function runWrite<T>(write: PendingWrite, deps: QueueEngineDeps<T>): Promise<{ queued: boolean; result?: T; idempotencyKey: string }> {
  const prepared = withIdempotency(write, deps.makeKey);

  if (!deps.configured) {
    await deps.enqueue(prepared);
    return { queued: true, idempotencyKey: prepared.body.idempotencyKey };
  }

  try {
    const result = await deps.send(prepared);
    return { queued: false, result, idempotencyKey: prepared.body.idempotencyKey };
  } catch (error) {
    if (deps.isConnectivityFailure(error)) {
      await deps.enqueue(prepared);
      return { queued: true, idempotencyKey: prepared.body.idempotencyKey };
    }
    throw error;
  }
}

export const errorCodeForDrain = (error: unknown, isConnectivityFailure: (error: unknown) => boolean): string =>
  isConnectivityFailure(error) ? 'offline' : isFinanceApiError(error) ? error.code : 'unknown';

export async function drainQueued(items: QueuedRow[], deps: DrainEngineDeps): Promise<{ sent: number; failed: number; halted: boolean }> {
  let sent = 0;
  let failed = 0;
  let halted = false;

  for (const item of items) {
    await deps.markAttempt(item.id);
    let code: string | null = null;
    try {
      await deps.send(item);
    } catch (error) {
      code = errorCodeForDrain(error, deps.isConnectivityFailure);
    }

    const decision = deps.decide(code);
    if (decision === 'halt') {
      await deps.markFailed(item.id, 'offline');
      halted = true;
      break;
    }

    await deps.markFailed(item.id, code ?? 'none');
    await deps.remove(item.id);

    if (decision === 'dropped') {
      failed += 1;
      continue;
    }

    await deps.invalidate(item.action);
    sent += 1;
  }

  return { sent, failed, halted };
}

export const isNetworkOnlyError = (error: unknown, typedCode: (code: string) => boolean): boolean => isOfflineError(error, typedCode);
