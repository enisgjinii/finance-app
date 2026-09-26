import { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useQueryClient } from '@tanstack/react-query';
import { Languages, Moon, Plus } from 'lucide-react';
import { writeLocalAddition } from '@finance/sheets-client';
import { Header } from '../components/layout/Header';
import { Sidebar } from '../components/layout/Sidebar';
import { AddTransactionModal, type TransactionDraft } from '../components/common/AddTransactionModal';
import type { Scope, TransactionType } from '@finance/engine';
import { CommandPalette, type PaletteAction } from '../components/common/CommandPalette';
import { DashboardSkeleton } from '../components/common/Skeleton';
import { Toast } from '../components/common/Toast';
import { NAV_PAGES, PAGE_COMPONENTS, type PageKey, type ScopeFilter } from './router';
import { useToast } from '../hooks/useToast';
import { useAccounts } from '../hooks/queries';
import { useAuthSession, useInvalidateSession } from '../hooks/useAuthSession';
import { LoginScreen } from '../components/auth/LoginScreen';
import { QueryError } from '../components/common/QueryState';
import { IS_MOCK } from '../services/financeApi';
import { useI18n } from '../i18n';
import { useTheme } from '../lib/theme';

const enter = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.35, ease: 'easeOut' as const } };

export default function App() {
  const { t, locale, setLocale } = useI18n();
  const { toggleTheme } = useTheme();
  const session = useAuthSession();
  const invalidateSession = useInvalidateSession();
  const [page, setPage] = useState<PageKey>('Overview');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [addPreset, setAddPreset] = useState<{ type?: TransactionType; scope?: Scope }>({});
  const [showPalette, setShowPalette] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { toast, showToast } = useToast();
  const queryClient = useQueryClient();
  const accounts = useAccounts();

  const goto = (p: PageKey) => {
    setPage(p);
    setNavOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };


  const openTransaction = (preset: { type?: TransactionType; scope?: Scope } = {}) => {
    setAddPreset(preset);
    setShowAdd(true);
  };

  const handlePageAdd = () => {
    if (page === 'Business') return openTransaction({ type: 'income', scope: 'business' });
    if (page === 'Overview' || page === 'Transactions') return openTransaction();
    showToast(t('toast.phaseLocked'));
  };

  // Global ⌘K / Ctrl+K opens the command palette.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowPalette((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const paletteActions = useMemo<PaletteAction[]>(
    () => [
      ...NAV_PAGES.map(({ key, labelKey, Icon }) => ({
        id: `goto-${key}`,
        label: t('palette.goTo', { page: t(labelKey) }),
        keywords: key,
        Icon,
        run: () => goto(key),
      })),
      { id: 'add', label: t('actions.addTransaction'), keywords: 'add transaction create', Icon: Plus, run: () => openTransaction() },
      { id: 'theme', label: t('palette.toggleTheme'), keywords: 'dark light theme', Icon: Moon, run: toggleTheme },
      {
        id: 'lang',
        label: t('palette.toggleLanguage'),
        keywords: 'language albanian english sq en',
        Icon: Languages,
        run: () => setLocale(locale === 'en' ? 'sq' : 'en'),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, locale, setLocale, toggleTheme],
  );

  /**
   * Phase 2 is read-only against the Google Sheet. Quick-add therefore only
   * persists in mock mode; in sheets mode it explains why saving is disabled.
   */
  const handleSave = (draft: TransactionDraft) => {
    if (!IS_MOCK) return;
    writeLocalAddition(draft);
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['transactions'] });
    setShowAdd(false);
    showToast(t('toast.mockSaved'));
  };

  const PageComponent = PAGE_COMPONENTS[page];

  // Phase A gate: in sheets mode the app renders only with an owner session.
  if (!IS_MOCK) {
    if (session.isPending) {
      return (
        <div className="app">
          <Sidebar page="Overview" onNavigate={() => undefined} />
          <main>
            <DashboardSkeleton />
          </main>
        </div>
      );
    }
    if (session.isError) {
      return (
        <div className="login-wrap">
          <QueryError error={session.error} />
        </div>
      );
    }
    if (!session.data?.authenticated) {
      return <LoginScreen onAuthenticated={invalidateSession} />;
    }
  }

  return (
    <div className={`app ${navOpen ? 'nav-open' : ''}`}>
      <Sidebar page={page} onNavigate={goto} />
      {navOpen && <div className="sidebar-backdrop" onClick={() => setNavOpen(false)} />}
      <main>
        {!IS_MOCK && session.data?.mode === 'dev' && <div className="chip-dev">{t('common.devMode')}</div>}
        <Header
          page={page}
          query={query}
          onQueryChange={setQuery}
          onAdd={() => openTransaction()}
          onOpenPalette={() => setShowPalette(true)}
          onToggleNav={() => setNavOpen((v) => !v)}
        />
        <AnimatePresence mode="wait">
          <motion.div key={page} {...enter}>
            <PageComponent scope={scope} setScope={setScope} onNavigate={goto} onAdd={handlePageAdd} query={query} notify={showToast} />
          </motion.div>
        </AnimatePresence>
      </main>
      {showAdd && (
        <AddTransactionModal
          accounts={(accounts.data ?? []).map((a) => a.name)}
          readOnlyMode={!IS_MOCK}
          onClose={() => setShowAdd(false)}
          onSave={handleSave}
          onBlockedSave={() => showToast(t('toast.readOnly'))}
          initialType={addPreset.type}
          initialScope={addPreset.scope}
        />
      )}
      <CommandPalette open={showPalette} actions={paletteActions} onClose={() => setShowPalette(false)} />
      <Toast toast={toast} />
    </div>
  );
}
