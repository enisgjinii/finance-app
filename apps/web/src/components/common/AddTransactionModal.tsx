import { useEffect, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import type { Scope, Transaction, TransactionType } from '@finance/engine';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { Select } from './Select';

export type TransactionDraft = Omit<Transaction, 'id' | 'verified'>;

const TYPES: { value: TransactionType; labelKey: MessageKey }[] = [
  { value: 'expense', labelKey: 'modal.expense' },
  { value: 'income', labelKey: 'modal.income' },
  { value: 'transfer', labelKey: 'modal.transfer' },
];

const SCOPES: { value: Scope; labelKey: MessageKey }[] = [
  { value: 'personal', labelKey: 'modal.personal' },
  { value: 'business', labelKey: 'modal.business' },
  { value: 'mixed', labelKey: 'modal.mixed' },
];

/**
 * Quick-add modal — same markup as the prototype. Saving is only possible in
 * mock mode; the sheets deployment is deliberately read-only in Phase 2, so
 * `readOnlyMode` disables the save action with an explanation.
 */
export function AddTransactionModal({
  accounts,
  readOnlyMode,
  onClose,
  onSave,
  onBlockedSave,
  initialType = 'expense',
  initialScope = 'personal',
}: {
  accounts: string[];
  readOnlyMode: boolean;
  onClose: () => void;
  onSave: (draft: TransactionDraft) => void;
  onBlockedSave: () => void;
  initialType?: TransactionType;
  initialScope?: Scope;
}) {
  const { t } = useI18n();

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const [type, setType] = useState<TransactionType>(initialType);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<Scope>(initialScope);
  const [account, setAccount] = useState(accounts[0] ?? 'Cash');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const numeric = Number(amount);
    if (!numeric || !description.trim()) return;
    if (readOnlyMode) {
      onBlockedSave();
      return;
    }
    onSave({
      amount: numeric,
      description: description.trim(),
      account,
      category: type === 'income' ? 'Freelance / Client' : 'Food & Restaurants',
      currency: 'EUR',
      date: new Date().toISOString().slice(0, 10),
      type,
      scope,
    });
  };

  return (
    <AnimatePresence>
      <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
        <motion.form
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-label={t('modal.title')}
          onClick={(event) => event.stopPropagation()}
          onSubmit={submit}
          initial={{ opacity: 0, y: 20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20 }}
        >
          <div className="modal-head">
            <div>
              <span className="label">{t('modal.quickAdd')}</span>
              <h2>{t('modal.title')}</h2>
            </div>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
          <div className="type-switch">
            {TYPES.map((option) => (
              <button type="button" className={type === option.value ? 'selected' : ''} onClick={() => setType(option.value)} key={option.value}>
                {t(option.labelKey)}
              </button>
            ))}
          </div>
          <label>
            {t('modal.amount')}
            <input className="amount-input" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" autoFocus />
            <span className="currency">EUR</span>
          </label>
          <label>
            {t('modal.description')}
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder={t('modal.descPlaceholder')} />
          </label>
          <div className="form-row">
            <label>
              {t('modal.scope')}
              <Select
                block
                value={scope}
                ariaLabel={t('modal.scope')}
                onChange={(next) => setScope(next as Scope)}
                options={SCOPES.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
              />
            </label>
            <label>
              {t('modal.account')}
              <Select
                block
                value={account}
                ariaLabel={t('modal.account')}
                onChange={setAccount}
                options={(accounts.length ? accounts : ['Cash']).map((name) => ({ value: name, label: name }))}
              />
            </label>
          </div>
          <label>
            {t('modal.note')} <span className="optional">{t('modal.optional')}</span>
            <textarea placeholder={t('modal.notePlaceholder')} />
          </label>
          {readOnlyMode && <p className="muted">{t('modal.readonlyNotice')}</p>}
          <button className="primary save" type="submit">
            {readOnlyMode ? t('modal.savesDisabled') : t('modal.save')}
          </button>
        </motion.form>
      </motion.div>
    </AnimatePresence>
  );
}
