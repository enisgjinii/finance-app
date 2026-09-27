import { useEffect, useState } from 'react';
import { Menu, Moon, Plus, Search, Sun } from 'lucide-react';
import { PAGE_TITLE_KEYS, type PageKey } from '../../app/router';
import { todayLine } from '../../lib/format';
import { useI18n } from '../../i18n';
import { useTheme } from '../../lib/theme';

const IS_MAC = typeof navigator === 'undefined' || /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);

/** Keystrokes are debounced so typing a description is one request, not twelve. */
const DEBOUNCE_MS = 300;

export function Header({
  page,
  query,
  onQueryChange,
  onAdd,
  onOpenPalette,
  onToggleNav,
}: {
  page: PageKey;
  query: string;
  onQueryChange: (value: string) => void;
  onAdd: () => void;
  onOpenPalette: () => void;
  onToggleNav: () => void;
}) {
  const { t, locale, setLocale } = useI18n();
  const { theme, toggleTheme } = useTheme();
  const [draft, setDraft] = useState(query);

  // Re-sync when the shell clears the query from elsewhere (e.g. navigation).
  useEffect(() => setDraft(query), [query]);

  useEffect(() => {
    if (draft === query) return;
    const timer = window.setTimeout(() => onQueryChange(draft), DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, query, onQueryChange]);

  return (
    <header>
      <button type="button" className="mobile-menu" onClick={onToggleNav} aria-label={t('header.navAria')}>
        <Menu />
      </button>
      <div>
        <p className="eyebrow">{todayLine(locale)}</p>
        <h1>{page === 'Overview' ? t('header.greeting') : t(PAGE_TITLE_KEYS[page])}</h1>
      </div>
      <div className="header-actions">
        <div className="search">
          <Search size={16} />
          <input
            aria-label={t('header.searchAria')}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t('header.search')}
            type="search"
          />
          {draft && (
            <button type="button" className="search-clear" onClick={() => setDraft('')} aria-label={t('transactions.clearFilters')}>
              ×
            </button>
          )}
          <button type="button" className="kbd-btn" onClick={onOpenPalette} title={t('header.commandMenu')} aria-label={t('header.commandMenu')}>
            {IS_MAC ? '⌘K' : 'Ctrl K'}
          </button>
        </div>
        <button
          className="icon-btn lang-toggle keep"
          title={t('header.langAria')}
          aria-label={t('header.langAria')}
          onClick={() => setLocale(locale === 'en' ? 'sq' : 'en')}
        >
          {locale === 'en' ? 'SQ' : 'EN'}
        </button>
        <button className="icon-btn theme-toggle keep" title={t('header.themeAria')} aria-label={t('header.themeAria')} onClick={toggleTheme}>
          {theme === 'dark' ? <Sun size={17} /> : <Moon size={17} />}
        </button>
        <button type="button" className="primary" onClick={onAdd}>
          <Plus size={17} />
          <span>{t('actions.addTransaction')}</span>
        </button>
      </div>
    </header>
  );
}
