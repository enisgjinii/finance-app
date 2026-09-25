import { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { useQueryClient } from '@tanstack/react-query';
import { writeLocalAddition } from '@finance/sheets-client';
import { Header } from '../components/layout/Header';
import { Sidebar } from '../components/layout/Sidebar';
import { AddTransactionModal, type TransactionDraft } from '../components/common/AddTransactionModal';
import { Toast } from '../components/common/Toast';
import { PAGE_COMPONENTS, type PageKey, type ScopeFilter } from './router';
import { useToast } from '../hooks/useToast';
import { useAccounts } from '../hooks/queries';
import { IS_MOCK } from '../services/financeApi';

const enter = { initial: { opacity: 0, y: 12 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.35, ease: 'easeOut' as const } };

export default function App() {
  const [page, setPage] = useState<PageKey>('Overview');
  const [scope, setScope] = useState<ScopeFilter>('all');
  const [showAdd, setShowAdd] = useState(false);
  const [query, setQuery] = useState('');
  const { toast, showToast } = useToast();
  const queryClient = useQueryClient();
  const accounts = useAccounts();

  const goto = (p: PageKey) => {
    setPage(p);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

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
    showToast('Transaction saved locally (mock mode)');
  };

  const PageComponent = PAGE_COMPONENTS[page];

  return (
    <div className="app">
      <Sidebar page={page} onNavigate={goto} />
      <main>
        <Header page={page} query={query} onQueryChange={setQuery} onAdd={() => setShowAdd(true)} />
        <AnimatePresence mode="wait">
          <motion.div key={page} {...enter}>
            <PageComponent scope={scope} setScope={setScope} onNavigate={goto} onAdd={() => setShowAdd(true)} query={query} notify={showToast} />
          </motion.div>
        </AnimatePresence>
      </main>
      {showAdd && (
        <AddTransactionModal
          accounts={(accounts.data ?? []).map((a) => a.name)}
          readOnlyMode={!IS_MOCK}
          onClose={() => setShowAdd(false)}
          onSave={handleSave}
          onBlockedSave={() => showToast('Read-only phase: writes to the Sheet arrive in Phase 3')}
        />
      )}
      <Toast toast={toast} />
    </div>
  );
}
