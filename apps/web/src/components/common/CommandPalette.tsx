import { useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useI18n } from '../../i18n';

export type PaletteAction = {
  id: string;
  label: string;
  keywords?: string;
  Icon: ComponentType<{ size?: number }>;
  run: () => void;
};

/** ⌘K palette: navigation, quick-add and appearance toggles. */
export function CommandPalette({ open, actions, onClose }: { open: boolean; actions: PaletteAction[]; onClose: () => void }) {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      inputRef.current?.focus();
    }
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter((a) => `${a.label} ${a.keywords ?? ''}`.toLowerCase().includes(q));
  }, [actions, query]);

  const runAt = (index: number) => {
    const action = filtered[index];
    if (!action) return;
    onClose();
    action.run();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="overlay"
          style={{ placeItems: 'start', paddingTop: '12vh' }}
          onClick={onClose}
        >
          <motion.div
            className="palette"
            role="dialog"
            aria-modal="true"
            aria-label={t('header.commandMenu')}
            initial={{ opacity: 0, y: 14, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 14 }}
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={inputRef}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') onClose();
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActive((i) => Math.min(filtered.length - 1, i + 1));
                }
                if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActive((i) => Math.max(0, i - 1));
                }
                if (e.key === 'Enter') {
                  e.preventDefault();
                  runAt(active);
                }
              }}
              placeholder={t('palette.placeholder')}
              aria-label={t('header.commandMenu')}
            />
            <div className="palette-list">
              {filtered.length ? (
                filtered.map((action, index) => (
                  <button key={action.id} className={`palette-item ${index === active ? 'active' : ''}`} onMouseEnter={() => setActive(index)} onClick={() => runAt(index)}>
                    <action.Icon size={15} />
                    {action.label}
                  </button>
                ))
              ) : (
                <div className="palette-empty">{t('palette.empty')}</div>
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
