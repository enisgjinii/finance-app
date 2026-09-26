import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Check, ChevronDown } from 'lucide-react';

export type SelectOption = { value: string; label: string };

/**
 * Designed replacement for native <select> — same compact border style as the
 * .filter chips, framer-motion popover, full keyboard support
 * (Arrows / Home / End / Enter / Space / Escape / Tab) and light+dark theming.
 */
export function Select({
  value,
  options,
  onChange,
  placeholder,
  ariaLabel,
  block,
}: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  /** Stretch to the container width (form fields) instead of chip width (toolbars). */
  block?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.value === value)));
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useRef(`select-list-${Math.random().toString(36).slice(2, 9)}`);

  /** Close the popover and return focus to the trigger (Escape, select, outside click). */
  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDocClick = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  useEffect(() => {
    if (open) menuRef.current?.focus();
  }, [open]);

  // Keep the highlighted option in view during keyboard navigation.
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);

  const select = (index: number) => {
    const option = options[index];
    if (!option) return;
    onChange(option.value);
    close();
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') close();
    else if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((i) => Math.min(options.length - 1, i + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((i) => Math.max(0, i - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setActive(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setActive(options.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(active);
    }
  };

  const selected = options.find((option) => option.value === value);
  const openMenu = () => {
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };

  return (
    <div className="select-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={triggerRef}
        className={`select-trigger ${block ? 'block' : ''}`}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : openMenu())}
        onKeyDown={(event) => {
          if (['ArrowDown', 'Enter', ' '].includes(event.key)) {
            event.preventDefault();
            openMenu();
          }
        }}
      >
        <span className="select-value">{selected ? selected.label : placeholder}</span>
        <ChevronDown size={13} className={`select-chev ${open ? 'up' : ''}`} />
      </button>
      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            id={listId.current}
            role="listbox"
            aria-label={ariaLabel}
            aria-activedescendant={`${listId.current}-${active}`}
            tabIndex={-1}
            className="select-menu"
            initial={{ opacity: 0, y: -4, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -4, scale: 0.98 }}
            transition={{ duration: 0.12 }}
            onKeyDown={onMenuKeyDown}
          >
            {options.map((option, index) => {
              const isSelected = option.value === value;
              return (
                <button
                  type="button"
                  key={option.value}
                  id={`${listId.current}-${index}`}
                  data-index={index}
                  role="option"
                  aria-selected={isSelected}
                  className={`select-option ${index === active ? 'active' : ''} ${isSelected ? 'selected' : ''}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => select(index)}
                >
                  <span className="select-option-label">{option.label}</span>
                  {isSelected && <Check size={13} />}
                </button>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
