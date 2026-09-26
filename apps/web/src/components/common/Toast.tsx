import { AnimatePresence, motion } from 'framer-motion';
import { Check } from 'lucide-react';

export function Toast({ toast }: { toast: string }) {
  return (
    <AnimatePresence>
      {toast && (
        <motion.div className="toast" role="status" aria-live="polite" initial={{ opacity: 0, y: 15 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 15 }}>
          <Check size={16} />
          {toast}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
