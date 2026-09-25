import type { ComponentType } from 'react';
import { Activity, BriefcaseBusiness, Car, LayoutDashboard, Receipt, Settings, Wallet } from 'lucide-react';
import { AccountsPage } from '../pages/AccountsPage';
import { BusinessPage } from '../pages/BusinessPage';
import { DashboardPage } from '../pages/DashboardPage';
import { InvoicesPage } from '../pages/InvoicesPage';
import { PlanningPage } from '../pages/PlanningPage';
import { SettingsPage } from '../pages/SettingsPage';
import { TransactionsPage } from '../pages/TransactionsPage';
import type { MessageKey } from '../i18n/en';

export type PageKey = 'Overview' | 'Transactions' | 'Accounts' | 'Business' | 'Planning' | 'Invoices' | 'Settings';

export type ScopeFilter = 'all' | 'personal' | 'business';

export type PageProps = {
  scope: ScopeFilter;
  setScope: (s: ScopeFilter) => void;
  onNavigate: (p: PageKey) => void;
  onAdd: () => void;
  query: string;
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
  { key: 'Settings', labelKey: 'nav.settings', Icon: Settings },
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
};

/** Simple in-memory page registry — the prototype had no URLs, so none were invented for it. */
export const PAGE_COMPONENTS: Record<PageKey, ComponentType<PageProps>> = {
  Overview: DashboardPage,
  Transactions: TransactionsPage,
  Accounts: AccountsPage,
  Business: BusinessPage,
  Planning: PlanningPage,
  Invoices: InvoicesPage,
  Settings: SettingsPage,
};
