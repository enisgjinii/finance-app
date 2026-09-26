import type { ComponentType } from 'react';
import { Activity, Bot, BriefcaseBusiness, Car, LayoutDashboard, Receipt, Settings as SettingsIcon, Wallet } from 'lucide-react';
import type { MessageKey } from '../i18n/en';

export type PageKey = 'Overview' | 'Transactions' | 'Accounts' | 'Business' | 'Planning' | 'Invoices' | 'Settings' | 'Integrations';

export type ScopeFilter = 'all' | 'personal' | 'business';

/** Everything the shell owns and hands to a page. */
export type PageProps = {
  scope: ScopeFilter;
  setScope: (scope: ScopeFilter) => void;
  onNavigate: (page: PageKey) => void;
  /** Opens the transaction editor, optionally pre-filled for a new record. */
  onAdd: (preset?: { type?: 'expense' | 'income' }) => void;
  /** Global search text from the header. */
  query: string;
  onOpenTransaction: (id: string) => void;
  notify: (message: string) => void;
};

/** Kept in the prototype's original order (main nav shows these seven, the bottom bar repeats the last two). */
export const NAV_PAGES: { key: PageKey; labelKey: MessageKey; Icon: ComponentType<{ size?: number }> }[] = [
  { key: 'Overview', labelKey: 'nav.overview', Icon: LayoutDashboard },
  { key: 'Transactions', labelKey: 'nav.transactions', Icon: Activity },
  { key: 'Accounts', labelKey: 'nav.accounts', Icon: Wallet },
  { key: 'Business', labelKey: 'nav.business', Icon: BriefcaseBusiness },
  { key: 'Planning', labelKey: 'nav.planning', Icon: Car },
  { key: 'Invoices', labelKey: 'nav.invoices', Icon: Receipt },
  { key: 'Settings', labelKey: 'nav.settings', Icon: SettingsIcon },
  { key: 'Integrations', labelKey: 'nav.integrations', Icon: Bot },
];

/** Header <h1> title per page (Overview uses the greeting instead). */
export const PAGE_TITLE_KEYS: Record<PageKey, MessageKey> = {
  Overview: 'nav.overview',
  Transactions: 'nav.transactions',
  Accounts: 'nav.accounts',
  Business: 'business.title',
  Planning: 'planning.title',
  Invoices: 'invoices.title',
  Settings: 'settings.title',
  Integrations: 'mcp.title',
};
