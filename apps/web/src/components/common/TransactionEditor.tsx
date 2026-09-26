import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { CREATABLE_TRANSACTION_TYPES, categoriesForType, toCents, type Scope, type TransactionType } from '@finance/engine';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/en';
import { Select } from './Select';
import { useAccounts } from '../../hooks/queries';
import { useCreateTransaction, useUpdateTransaction, type CreateTransactionVars } from '../../hooks/mutations';
import { newIdempotencyKey, versionGuard } from '../../lib/writeGuards';
import type { Transaction } from '../../lib/types';

const SCOPES: { value: Scope; labelKey: MessageKey }[] = [
  { value: 'personal', labelKey: 'modal.personal' },
  { value: 'business', labelKey: 'modal.business' },
  { value: 'mixed', labelKey: 'modal.mixed' },
];

const TYPE_KEYS: Record<string, MessageKey> = {
  income: 'type.income',
  expense: 'type.expense',
  transfer: 'type.transfer',
  refund: 'type.refund',
  currencyExchange: 'type.currencyExchange',
};

const today = () => new Date().toISOString().slice(0, 10);

/**
 * The real transaction editor: create and edit in one form.
 *
 * Money is entered as a decimal and converted to integer cents exactly once, on
 * submit. A currency exchange requires the destination account, the destination
 * amount, a different destination currency, and the rate the user actually got —
 * the form will not submit without it, and nothing here ever fetches a rate.
 */
export function TransactionEditor({
  editing,
  presetType,
  presetScope,
  onClose,
  onSaved,
}: {
  editing?: Transaction | null;
  presetType?: TransactionType;
  presetScope?: Scope;
  onClose: () => void;
  onSaved?: (transaction: Transaction) => void;
}) {
  const { t } = useI18n();
  const accounts = useAccounts();
  const create = useCreateTransaction();
  const update = useUpdateTransaction();
  // One key per opened form, reused across retries of the SAME submission.
  const idempotencyKey = useRef(newIdempotencyKey('web-tx'));

  const accountNames = useMemo(() => (accounts.data ?? []).map((account) => account.name), [accounts.data]);

  const [type, setType] = useState<TransactionType>(presetType ?? 'expense');
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<'EUR' | 'USD'>('EUR');
  const [date, setDate] = useState(today());
  const [description, setDescription] = useState('');
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [scope, setScope] = useState<Scope>(presetScope ?? 'personal');
  const [note, setNote] = useState('');
  const [client, setClient] = useState('');
  const [project, setProject] = useState('');
  const [destinationAccount, setDestinationAccount] = useState('');
  const [destinationAmount, setDestinationAmount] = useState('');
  const [destinationCurrency, setDestinationCurrency] = useState<'EUR' | 'USD'>('USD');
  const [appliedRate, setAppliedRate] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const firstField = useRef<HTMLInputElement>(null);

  // Seed the form from the record being edited. Keyed on the record id, so
  // opening a different transaction re-seeds and editing the same one does not
  // clobber what the user has typed.
  const editingId = editing?.id ?? null;
  useEffect(() => {
    if (!editing || editing.id !== editingId) return;
    setType(editing.type === 'cardHold' || editing.type === 'reconciliation' || editing.type === 'pending' ? 'expense' : editing.type);
    setAmount(String(editing.amount));
    setCurrency(editing.currency);
    setDate(editing.date);
    setDescription(editing.description);
    setAccount(editing.account);
    setCategory(editing.category);
    setScope(editing.scope);
    setNote(editing.note ?? '');
    setClient(editing.client ?? '');
    setProject(editing.project ?? '');
    setDestinationAccount(editing.destinationAccount ?? '');
    setDestinationAmount(editing.destinationAmount === undefined ? '' : String(editing.destinationAmount));
    setDestinationCurrency(editing.destinationCurrency ?? 'USD');
    setAppliedRate(editing.appliedRate === undefined ? '' : String(editing.appliedRate));
  }, [editing, editingId]);

  useEffect(() => {
    firstField.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Keep the account selection valid once the accounts load.
  useEffect(() => {
    if (!account && accountNames.length) setAccount(accountNames[0]);
  }, [accountNames, account]);

  const categoryOptions = useMemo(() => categoriesForType(type === 'refund' ? 'refund' : type === 'income' ? 'income' : 'expense').map((item) => item.name), [type]);

  // Switching type must not leave a category that cannot belong to it.
  useEffect(() => {
    if (category && !categoryOptions.includes(category)) setCategory(categoryOptions[0] ?? 'Other');
  }, [categoryOptions, category]);

  const isTransfer = type === 'transfer';
  const isExchange = type === 'currencyExchange';
  const busy = create.isPending || update.isPending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setFormError(null);

    const numeric = Number(amount);
    if (!Number.isFinite(numeric) || numeric <= 0) {
      setFormError(t('editor.errorAmount'));
      return;
    }
    if (!description.trim()) {
      setFormError(t('editor.errorDescription'));
      return;
    }
    if (!account) {
      setFormError(t('editor.errorAccount'));
      return;
    }
    if (isTransfer && (!destinationAccount || destinationAccount.trim().toLowerCase() === account.trim().toLowerCase())) {
      setFormError(t('editor.errorTransfer'));
      return;
    }
    if (isExchange) {
      const destination = Number(destinationAmount);
      if (!destinationAccount) {
        setFormError(t('editor.errorExchangeAccount'));
        return;
      }
      if (!Number.isFinite(destination) || destination <= 0) {
        setFormError(t('editor.errorExchangeAmount'));
        return;
      }
      if (destinationCurrency === currency) {
        setFormError(t('editor.errorExchangeCurrency'));
        return;
      }
      const rate = Number(appliedRate);
      if (!Number.isFinite(rate) || rate <= 0) {
        setFormError(t('editor.errorExchangeRate'));
        return;
      }
    }

    const base: CreateTransactionVars = {
      type,
      amountCents: toCents(numeric),
      currency,
      date,
      description: description.trim(),
      account,
      category: category || 'Other',
      scope,
      note: note.trim() || undefined,
      client: client.trim() || undefined,
      project: project.trim() || undefined,
      ...(isTransfer || isExchange ? { destinationAccount } : {}),
      ...(isExchange
        ? {
            destinationAmountCents: toCents(Number(destinationAmount)),
            destinationCurrency,
            appliedRate: Number(appliedRate),
          }
        : {}),
    };

    try {
      if (editing) {
        const updated = await update.mutateAsync({
          id: editing.id,
          ...base,
          ...versionGuard(editing),
        });
        onSaved?.(updated);
      } else {
        const created = await create.mutateAsync({ ...base, idempotencyKey: idempotencyKey.current });
        onSaved?.(created);
      }
      onClose();
    } catch {
      // The hook already reported the typed error; keep the form open so the
      // user can correct and resubmit.
    }
  };

  return (
    <AnimatePresence>
      <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={onClose}>
        <motion.form
          className="modal"
          role="dialog"
          aria-modal="true"
          aria-label={editing ? t('editor.editTitle') : t('editor.title')}
          onClick={(event) => event.stopPropagation()}
          onSubmit={submit}
          initial={{ opacity: 0, y: 20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: 20 }}
        >
          <div className="modal-head">
            <div>
              <span className="label">{editing ? t('editor.editLabel') : t('editor.label')}</span>
              <h2>{editing ? t('editor.editTitle') : t('editor.title')}</h2>
            </div>
            <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.close')}>
              <X size={18} />
            </button>
          </div>

          <div className="type-switch" role="group" aria-label={t('editor.type')}>
            {CREATABLE_TRANSACTION_TYPES.map((option) => (
              <button
                type="button"
                className={type === option ? 'selected' : ''}
                onClick={() => setType(option)}
                key={option}
                aria-pressed={type === option}
              >
                {t(TYPE_KEYS[option] ?? 'type.expense')}
              </button>
            ))}
          </div>

          <label>
            {t('editor.amount')}
            <input
              ref={firstField}
              className="amount-input"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              inputMode="decimal"
              placeholder="0.00"
              required
            />
          </label>

          <div className="form-row">
            <label>
              {t('editor.currency')}
              <Select
                block
                value={currency}
                ariaLabel={t('editor.currency')}
                onChange={(next) => setCurrency(next === 'USD' ? 'USD' : 'EUR')}
                options={[
                  { value: 'EUR', label: 'EUR' },
                  { value: 'USD', label: 'USD' },
                ]}
              />
            </label>
            <label>
              {t('editor.date')}
              <input type="date" value={date} onChange={(event) => setDate(event.target.value)} required />
            </label>
          </div>

          <label>
            {t('editor.description')}
            <input value={description} onChange={(event) => setDescription(event.target.value)} placeholder={t('editor.descPlaceholder')} required maxLength={120} />
          </label>

          <div className="form-row">
            <label>
              {t('editor.account')}
              <Select
                block
                value={account}
                ariaLabel={t('editor.account')}
                onChange={setAccount}
                options={accountNames.length ? accountNames.map((name) => ({ value: name, label: name })) : [{ value: '', label: t('editor.noAccounts') }]}
              />
            </label>
            <label>
              {t('editor.category')}
              <Select
                block
                value={category}
                ariaLabel={t('editor.category')}
                onChange={setCategory}
                options={(categoryOptions.length ? categoryOptions : ['Other']).map((name) => ({ value: name, label: name }))}
              />
            </label>
          </div>

          {isTransfer && (
            <label>
              {t('editor.destinationAccount')}
              <Select
                block
                value={destinationAccount}
                ariaLabel={t('editor.destinationAccount')}
                onChange={setDestinationAccount}
                options={[{ value: '', label: t('editor.chooseAccount') }, ...accountNames.filter((name) => name !== account).map((name) => ({ value: name, label: name }))]}
              />
            </label>
          )}

          {isExchange && (
            <>
              <label>
                {t('editor.destinationAccount')}
                <Select
                  block
                  value={destinationAccount}
                  ariaLabel={t('editor.destinationAccount')}
                  onChange={setDestinationAccount}
                  options={[{ value: '', label: t('editor.chooseAccount') }, ...accountNames.filter((name) => name !== account).map((name) => ({ value: name, label: name }))]}
                />
              </label>
              <div className="form-row">
                <label>
                  {t('editor.destinationAmount')}
                  <input value={destinationAmount} onChange={(event) => setDestinationAmount(event.target.value)} inputMode="decimal" placeholder="0.00" required />
                </label>
                <label>
                  {t('editor.destinationCurrency')}
                  <Select
                    block
                    value={destinationCurrency}
                    ariaLabel={t('editor.destinationCurrency')}
                    onChange={(next) => setDestinationCurrency(next === 'EUR' ? 'EUR' : 'USD')}
                    options={[
                      { value: 'EUR', label: 'EUR' },
                      { value: 'USD', label: 'USD' },
                    ]}
                  />
                </label>
              </div>
              <label>
                {t('editor.appliedRate')}
                <input value={appliedRate} onChange={(event) => setAppliedRate(event.target.value)} inputMode="decimal" placeholder="1.0850" required />
              </label>
              <p className="muted">{t('editor.rateHint')}</p>
            </>
          )}

          <div className="form-row">
            <label>
              {t('editor.scope')}
              <Select
                block
                value={scope}
                ariaLabel={t('editor.scope')}
                onChange={(next) => setScope(next as Scope)}
                options={SCOPES.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
              />
            </label>
            <label>
              {t('editor.client')}
              <input value={client} onChange={(event) => setClient(event.target.value)} maxLength={120} />
            </label>
          </div>

          <div className="form-row">
            <label>
              {t('editor.project')}
              <input value={project} onChange={(event) => setProject(event.target.value)} maxLength={120} />
            </label>
            <label>
              {t('editor.note')}
              <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
            </label>
          </div>

          {formError && (
            <p className="form-error" role="alert">
              {formError}
            </p>
          )}

          <button className="primary save" type="submit" disabled={busy}>
            {busy ? t('editor.saving') : editing ? t('editor.saveChanges') : t('editor.save')}
          </button>
        </motion.form>
      </motion.div>
    </AnimatePresence>
  );
}
