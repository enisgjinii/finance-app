import { Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Languages, Moon, Plus } from 'lucide-react';
import { Header } from '../components/layout/Header';
import { Sidebar } from '../components/layout/Sidebar';
import type { PaletteAction } from '../components/common/CommandPalette';
import { DashboardSkeleton } from '../components/common/Skeleton';
import { Toast } from '../components/common/Toast';
import { NAV_PAGES, PAGE_TITLE_KEYS, type PageKey, type PageProps, type ScopeFilter } from './router';
import { useToast } from '../hooks/useToast';
import { useAuthSession, useInvalidateSession } from '../hooks/useAuthSession';
import { useTransaction } from '../hooks/queries';
import { LoginScreen } from '../components/auth/LoginScreen';
import { QueryError } from '../components/common/QueryState';
import { IS_MOCK } from '../services/financeApi';
import { useI18n } from '../i18n';
import { useTheme } from '../lib/theme';
// Pages are separate chunks so the shell and first loading state do not ship
// invoice, planning, settings, MCP, or dashboard-only code up front.
const loadDashboard = () => import('../pages/DashboardPage').then((m) => ({ default: m.DashboardPage }));
const loadAccounts = () => import('../pages/AccountsPage').then((m) => ({ default: m.AccountsPage }));
const loadBusiness = () => import('../pages/BusinessPage').then((m) => ({ default: m.BusinessPage }));
const loadInvoices = () => import('../pages/InvoicesPage').then((m) => ({ default: m.InvoicesPage }));
const loadPlanning = () => import('../pages/PlanningPage').then((m) => ({ default: m.PlanningPage }));
const loadSettings = () => import('../pages/SettingsPage').then((m) => ({ default: m.SettingsPage }));
const loadTransactions = () => import('../pages/TransactionsPage').then((m) => ({ default: m.TransactionsPage }));
const loadIntegrations = () => import('../pages/IntegrationsPage').then((m) => ({ default: m.IntegrationsPage }));
const DashboardPage = lazy(loadDashboard);
const AccountsPage = lazy(loadAccounts);
const BusinessPage = lazy(loadBusiness);
const InvoicesPage = lazy(loadInvoices);
const PlanningPage = lazy(loadPlanning);
const SettingsPage = lazy(loadSettings);
const TransactionsPage = lazy(loadTransactions);
const IntegrationsPage = lazy(loadIntegrations);
// Overlays are only mounted on a user action, so they are loaded on demand
// instead of riding along in the first-paint chunk.
const TransactionEditor = lazy(() => import('../components/common/TransactionEditor').then((m) => ({ default: m.TransactionEditor })));
const CommandPalette = lazy(() => import('../components/common/CommandPalette').then((m) => ({ default: m.CommandPalette })));
const TransactionDetail = lazy(() => import('../components/common/TransactionDetail').then((m) => ({ default: m.TransactionDetail })));
import type { Scope, TransactionType } from '@finance/engine';

const enter = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.35, ease: 'easeOut' as const } };

export default function App() {
  const { t, locale, setLocale } = useI18n();
  const { toggleTheme } = useTheme();
  const session = useAuthSession();
  const invalidateSession = useInvalidateSession();
  const [page, setPage] = useState<PageKey>('Overview');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [editor, setEditor] = useState<{ presetType?: TransactionType; presetScope?: Scope } | null>(null);
  const [openTransactionId, setOpenTransactionId] = useState<string | null>(null);
  const [showPalette, setShowPalette] = useState(false);
  const [navOpen, setNavOpen] = useState(false);
  const [query, setQuery] = useState('');
  const { notify } = useToast();

  const goto = useCallback((next: PageKey) => {
    setPage(next);
    setNavOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openEditor = (preset: { type?: TransactionType; scope?: Scope } = {}) =>
    setEditor({ presetType: preset.type, presetScope: preset.scope });

  /** The overview "add" button is context-aware, exactly as in the prototype. */
  const handlePageAdd = useCallback((preset?: { type?: 'expense' | 'income' }) => {
    if (page === 'Business') return openEditor({ type: 'income', scope: 'business' });
    if (page === 'Invoices') return goto('Invoices');
    openEditor({ type: preset?.type, scope: scope === 'business' ? 'business' : scope === 'personal' ? 'personal' : undefined });
  }, [goto, page, scope]);

  // Global ⌘K / Ctrl+K opens the command palette.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setShowPalette((open) => !open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Warm route chunks after the first interaction point so navigation does not
  // pay a network round-trip for every page while keeping the initial bundle small.
  useEffect(() => {
    const warmRoutes = () => {
      void Promise.all([loadDashboard(), loadAccounts(), loadBusiness(), loadInvoices(), loadPlanning(), loadSettings(), loadTransactions(), loadIntegrations()]);
    };
    const idle = window.setTimeout(warmRoutes, 1500);
    return () => window.clearTimeout(idle);
  }, []);

  useEffect(() => {
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setShowPalette(false);
      setNavOpen(false);
      setEditor(null);
      setOpenTransactionId(null);
    };
    window.addEventListener('keydown', onEscape);
    return () => window.removeEventListener('keydown', onEscape);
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
      { id: 'add', label: t('actions.addTransaction'), keywords: 'add transaction create', Icon: Plus, run: () => openEditor() },
      { id: 'theme', label: t('palette.toggleTheme'), keywords: 'dark light theme', Icon: Moon, run: toggleTheme },
      {
        id: 'lang',
        label: t('palette.toggleLanguage'),
        keywords: 'language albanian english sq en',
        Icon: Languages,
        run: () => setLocale(locale === 'en' ? 'sq' : 'en'),
      },
    ],
    [t, locale, setLocale, toggleTheme],
  );

  /**
   * Each page gets only the props it declares. Writing the switch out keeps the
   * contract checked by the compiler instead of hidden behind a loose registry.
   */
  const pageProps: PageProps = { scope, setScope, onNavigate: goto, onAdd: handlePageAdd, query, onOpenTransaction: setOpenTransactionId, notify };
  const renderPage = () => {
    switch (page) {
      case 'Overview':
        return <DashboardPage scope={scope} setScope={setScope} onNavigate={goto} onOpenTransaction={setOpenTransactionId} />;
      case 'Transactions':
        return <TransactionsPage query={query} onQueryChange={setQuery} onAdd={handlePageAdd} onOpenTransaction={setOpenTransactionId} />;
      case 'Accounts':
        return <AccountsPage />;
      case 'Business':
        return <BusinessPage query={query} />;
      case 'Planning':
        return <PlanningPage />;
      case 'Invoices':
        return <InvoicesPage />;
      case 'Settings':
        return <SettingsPage notify={pageProps.notify} />;
      case 'Integrations':
        return <IntegrationsPage notify={pageProps.notify} />;
      default:
        return <DashboardPage scope={scope} setScope={setScope} onNavigate={goto} onOpenTransaction={setOpenTransactionId} />;
    }
  };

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
          onAdd={() => openEditor()}
          onOpenPalette={() => setShowPalette(true)}
          onToggleNav={() => setNavOpen((open) => !open)}
        />
        <AnimatePresence mode="wait">
          <motion.div key={page} {...enter} transition={{ duration: 0.16, ease: 'easeOut' }}>
            <Suspense fallback={<DashboardSkeleton />}>{renderPage()}</Suspense>
          </motion.div>
        </AnimatePresence>
      </main>
      {editor && (
        <Suspense fallback={null}>
          <TransactionEditor
            presetType={editor.presetType}
            presetScope={editor.presetScope}
            onClose={() => setEditor(null)}
            onSaved={(created) => {
              setEditor(null);
              setOpenTransactionId(created.id);
            }}
          />
        </Suspense>
      )}
      {openTransactionId && <OpenTransaction id={openTransactionId} onClose={() => setOpenTransactionId(null)} />}
      <Suspense fallback={null}>
        <CommandPalette open={showPalette} actions={paletteActions} onClose={() => setShowPalette(false)} />
      </Suspense>
    </div>
  );
}

/**
 * Detail is read fresh from the ledger rather than from the list row, so a void
 * or an attachment made elsewhere shows the current syncVersion immediately.
 */
function OpenTransaction({ id, onClose }: { id: string; onClose: () => void }) {
  const { t } = useI18n();
  const transaction = useTransaction(id);
  if (transaction.isPending) return null;
  if (transaction.isError || !transaction.data) {
    return (
      <div className="overlay" onClick={onClose}>
        <div className="modal" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
          <QueryError error={transaction.error ?? new Error(t('errors.notFound.title'))} />
          <div className="row-actions">
            <button className="outline" onClick={onClose}>
              {t('common.close')}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return <Suspense fallback={null}><TransactionDetail transaction={transaction.data} onClose={onClose} /></Suspense>;
}
