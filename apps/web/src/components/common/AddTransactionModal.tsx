import { useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import type { Scope, Transaction, TransactionType } from '@finance/engine';

export type TransactionDraft = Omit<Transaction, 'id' | 'verified'>;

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
}: {
  accounts: string[];
  readOnlyMode: boolean;
  onClose: () => void;
  onSave: (draft: TransactionDraft) => void;
  onBlockedSave: () => void;
}) {
  const [type, setType] = useState<TransactionType>('expense');
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [scope, setScope] = useState<Scope>('personal');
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
      <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
        <motion.form
          className="modal"
          onSubmit={submit}
          initial={{ opacity: 0, y: 20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20 }}
        >
          <div className="modal-head">
            <div>
              <span className="label">Quick add</span>
              <h2>Add transaction</h2>
            </div>
            <button type="button" className="icon-btn" onClick={onClose}>
              <X size={18} />
            </button>
          </div>
          <div className="type-switch">
            {(['expense', 'income', 'transfer'] as TransactionType[]).map((t) => (
              <button type="button" className={type === t ? 'selected' : ''} onClick={() => setType(t)} key={t}>
                {t[0].toUpperCase() + t.slice(1)}
              </button>
            ))}
          </div>
          <label>
            Amount
            <input className="amount-input" value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" placeholder="0.00" autoFocus />
            <span className="currency">EUR</span>
          </label>
          <label>
            Description
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Lunch at Soma" />
          </label>
          <div className="form-row">
            <label>
              Scope
              <select value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
                <option value="personal">Personal</option>
                <option value="business">Business</option>
                <option value="mixed">Mixed</option>
              </select>
            </label>
            <label>
              Account
              <select value={account} onChange={(e) => setAccount(e.target.value)}>
                {(accounts.length ? accounts : ['Cash']).map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Note <span className="optional">Optional</span>
            <textarea placeholder="Add context for future you…" />
          </label>
          {readOnlyMode && <p className="muted">The Google Sheet deployment is read-only in this phase — saving stays disabled until totals are verified.</p>}
          <button className="primary save" type="submit">
            {readOnlyMode ? 'Saves disabled (read-only phase)' : 'Save transaction'}
          </button>
        </motion.form>
      </motion.div>
    </AnimatePresence>
  );
}
