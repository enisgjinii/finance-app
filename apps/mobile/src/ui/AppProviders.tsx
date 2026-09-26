import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { openDatabase, oldestSyncStamp } from '../storage/cache';
import { queueSize } from '../storage/queue';
import { flushQueue } from '../sync/offline';
import { clearSessionCookie, readNativeSession, requireApiUrl, saveNativeSession, type NativeSession } from '../api/client';
import { biometricCapability, requireOwner, type BiometricState } from '../auth/biometrics';
import { signOutGoogle } from '../auth/google';

/**
 * App-wide state that is not server data: connectivity, the write queue, the
 * cache freshness stamp, the owner session, and the biometric lock.
 *
 * Reads live in the offline layer, not here — this provider only owns what the
 * user needs to know about the state of the device.
 */
type AppState = {
  ready: boolean;
  signedIn: boolean;
  /** True while the biometric prompt is satisfied for this app session. */
  unlocked: boolean;
  biometrics: BiometricState;
  unlock: () => Promise<void>;
  cacheSyncedAt: string | null;
  /** Writes waiting for connectivity. */
  pendingWrites: number;
  /** Last error from a queue flush, for a persistent banner. */
  queueError: string | null;
  refreshQueue: () => Promise<void>;
  signIn: (idToken: string) => Promise<void>;
  signOut: () => Promise<void>;
};

const AppContext = createContext<AppState | null>(null);

export function AppProviders({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(false);
  const [unlocked, setUnlocked] = useState(false);
  const [biometrics, setBiometrics] = useState<BiometricState>({ kind: 'blocked', reason: 'Checking…' });
  const [cacheSyncedAt, setCacheSyncedAt] = useState<string | null>(null);
  const [pendingWrites, setPendingWrites] = useState(0);
  const [queueError, setQueueError] = useState<string | null>(null);

  const refreshQueue = useCallback(async () => {
    const [size, oldest] = await Promise.all([queueSize(), oldestSyncStamp()]);
    setPendingWrites(size);
    setCacheSyncedAt(oldest);
  }, []);

  // The session is whatever is in the keystore. The gateway is the authority; a
  // stale cookie simply produces a 401 and the router shows the sign-in screen.
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        await openDatabase();
        const session = await readNativeSession();
        const capability = await biometricCapability();
        if (cancelled) return;
        setSignedIn(Boolean(session));
        setBiometrics(capability);
        // No biometrics on this device means no gate to satisfy, so the app is
        // usable; a device that *has* them stays locked until the owner proves
        // it. The capability check is what distinguishes the two.
        if (!session || capability.kind !== 'ready') setUnlocked(true);
      } catch {
        if (!cancelled) setSignedIn(false);
      } finally {
        if (!cancelled) {
          await refreshQueue();
          if (!cancelled) setReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [refreshQueue]);

  const unlock = useCallback(async () => {
    const ok = await requireOwner();
    if (ok) setUnlocked(true);
  }, []);

  // Drain the queue as soon as the app opens: a write queued on the train
  // should land on the next launch, not wait for a manual refresh.
  useEffect(() => {
    if (!ready || !signedIn || !unlocked) return;
    let cancelled = false;
    void (async () => {
      try {
        const outcome = await flushQueue();
        if (cancelled) return;
        if (outcome.failed > 0) setQueueError(`${outcome.failed} queued write(s) were rejected by the server.`);
        await refreshQueue();
      } catch {
        // Still offline. The queue keeps its entries and the next attempt retries.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ready, signedIn, unlocked, refreshQueue]);

  const signIn = useCallback(
    async (idToken: string) => {
      const response = await fetch(requireApiUrl('/api/auth/session'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ credential: idToken, client: 'native' }) });
      if (!response.ok) throw new Error('The gateway did not accept that Google credential.');
      const payload = (await response.json()) as Partial<NativeSession>;
      if (!payload.token || payload.purpose !== 'native' || typeof payload.expiresAt !== 'number') {
        throw new Error('The gateway did not issue a valid native session.');
      }
      await saveNativeSession({ token: payload.token, purpose: 'native', expiresAt: payload.expiresAt });
      setSignedIn(true);
      setUnlocked(true);
      await refreshQueue();
    },
    [refreshQueue],
  );

  const signOut = useCallback(async () => {
    try {
      await fetch(requireApiUrl('/api/auth/session'), { method: 'DELETE', credentials: 'omit' });
    } catch {
      // The local session is cleared regardless; the server cookie expires on
      // its own and the next sign-in replaces it.
    }
    await signOutGoogle();
    await clearSessionCookie();
    setSignedIn(false);
    setUnlocked(false);
    await refreshQueue();
  }, [refreshQueue]);

  const value = useMemo<AppState>(
    () => ({ ready, signedIn, unlocked, biometrics, unlock, cacheSyncedAt, pendingWrites, queueError, refreshQueue, signIn, signOut }),
    [ready, signedIn, unlocked, biometrics, unlock, cacheSyncedAt, pendingWrites, queueError, refreshQueue, signIn, signOut],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppState {
  const value = useContext(AppContext);
  if (!value) throw new Error('useApp must be called inside <AppProviders>.');
  return value;
}
