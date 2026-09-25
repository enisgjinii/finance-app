import { motion } from 'framer-motion';
import { CreditCard, Landmark, Smartphone, Users, Wallet } from 'lucide-react';
import { formatCents } from '@finance/engine';
import type { Account } from '@finance/engine';
import { useI18n } from '../../i18n';

const ICONS = [
  [/mastercard|card/i, CreditCard],
  [/paysera|revolut|digital|paypal/i, Smartphone],
  [/teb|raiffeisen|bank/i, Landmark],
  [/anita|held|external/i, Users],
] as const;

function iconFor(account: Account) {
  for (const [pattern, Icon] of ICONS) if (pattern.test(`${account.name} ${account.type}`)) return Icon;
  return Wallet;
}

export function AccountCard({ account }: { account: Account }) {
  const { t } = useI18n();
  const Icon = iconFor(account);
  const included = account.includeInTotal;
  return (
    <motion.div className="account-card" whileHover={{ y: -3 }} key={account.id}>
      <div className="account-top">
        <div className="metric-icon">
          <Icon size={18} />
        </div>
        <span className={`status ${included ? 'live' : ''}`}>{account.status}</span>
      </div>
      <strong>{account.name}</strong>
      <small>{account.type}</small>
      <h2>{formatCents(account.balanceCents, account.currency)}</h2>
      <span className="muted">{included ? t('accounts.included') : t('accounts.notIncluded')}</span>
    </motion.div>
  );
}
