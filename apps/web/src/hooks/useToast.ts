import { useCallback, useRef, useState } from 'react';

/** Prototype toast behaviour, extracted from the old single-file App. */
export const useToast = (durationMs = 2800) => {
  const [toast, setToast] = useState('');
  const timer = useRef<number | undefined>(undefined);

  const showToast = useCallback(
    (message: string) => {
      setToast(message);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setToast(''), durationMs);
    },
    [durationMs],
  );

  return { toast, showToast };
};
