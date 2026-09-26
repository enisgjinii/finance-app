import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * One toast channel for the whole app.
 *
 * Mutation hooks live deep inside pages, so the message has to travel through
 * context — a page-local `useState` would render a toast nobody can see.
 */
type ToastValue = {
  /** Current message, or `''` when idle. */
  toast: string;
  /** Queue a message. Replaces the current one and restarts the timer. */
  notify: (message: string) => void;
};

const ToastContext = createContext<ToastValue | null>(null);

export function ToastProvider({ children, durationMs = 3200 }: { children: ReactNode; durationMs?: number }) {
  const [toast, setToast] = useState('');
  const timer = useRef<number | undefined>(undefined);

  const notify = useCallback(
    (message: string) => {
      setToast(message);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setToast(''), durationMs);
    },
    [durationMs],
  );

  // Clearing on unmount stops a pending timer from updating a dead tree.
  const value = useMemo<ToastValue>(() => ({ toast, notify }), [toast, notify]);

  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
}

export function useToast(): ToastValue {
  const value = useContext(ToastContext);
  if (!value) throw new Error('useToast must be called inside <ToastProvider>.');
  return value;
}
