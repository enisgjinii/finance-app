import { motion } from 'framer-motion';
import { CreditCard, Landmark, Smartphone, Wallet } from 'lucide-react';
import { formatCents } from '@finance/engine';
import type { Account } from '@finance/engine';
import { useI18n } from '../../i18n';
import type { MessageKey } from '../../i18n/en';

const ICONS = [
  [/mastercard|card|kartë/i, CreditCard],
  [/paysera|revolut|digital|paypal|onefor|portofoll/i, Smartphone],
  [/teb|raiffeisen|bank/i, Landmark],
] as const;

function iconFor(account: Account) {
  const haystack = `${account.name} ${account.type}`.toLowerCase();
  for (const [pattern, Icon] of ICONS) if (pattern.test(haystack)) return Icon;
  return Wallet;
}

/** Known Sheet statuses/types are labeled per language; unknown values render as stored. */
const STATUS_LABELS: Record<string, { key: MessageKey; tone: 'live' | 'closed' | 'review' }> = {
  aktiv: { key: 'accounts.statusActive', tone: 'live' },
  active: { key: 'accounts.statusActive', tone: 'live' },
  open: { key: 'accounts.statusActive', tone: 'live' },
  'mbyllur / historike': { key: 'accounts.statusClosed', tone: 'closed' },
  closed: { key: 'accounts.statusClosed', tone: 'closed' },
  'verifikuar manualisht': { key: 'accounts.statusVerified', tone: 'review' },
};

const TYPE_LABELS: Record<string, MessageKey> = {
  bankë: 'accounts.typeBank',
  bank: 'accounts.typeBank',
  kartë: 'accounts.typeCard',
  card: 'accounts.typeCard',
  portofol: 'accounts.typeWallet',
  portofoll: 'accounts.typeWallet',
  wallet: 'accounts.typeWallet',
  'para në dorë': 'accounts.typeCash',
  cash: 'accounts.typeCash',
};

export function AccountCard({ account }: { account: Account }) {
  const { t } = useI18n();
  const Icon = iconFor(account);
  const included = account.includeInTotal;
  const status = STATUS_LABELS[account.status.trim().toLowerCase()];
  const statusLabel = status ? t(status.key) : account.status;
  const typeKey = TYPE_LABELS[account.type.trim().toLowerCase()];
  const typeLabel = typeKey ? t(typeKey) : account.type;
  const pillClass = `status ${status ? status.tone : 'review'}`;

  return (
    <motion.div className="account-card" whileHover={{ y: -3 }} key={account.id}>
      <div className="account-top">
        <div className="account-icon">
          <Icon size={16} />
        </div>
        <div className="account-id">
          <strong title={account.name}>{account.name}</strong>
          <small>{typeLabel}</small>
        </div>
        <span className={pillClass}>{statusLabel}</span>
      </div>
      <div className="account-balance">{formatCents(account.balanceCents, account.currency)}</div>
      <div className="account-foot">
        <span className="muted">{included ? t('accounts.included') : t('accounts.notIncluded')}</span>
        {account.source && <span className="account-source">{account.source}</span>}
      </div>
    </motion.div>
  );
}
