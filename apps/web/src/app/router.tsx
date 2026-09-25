import type { ComponentType } from 'react';
import { Activity, BriefcaseBusiness, Car, LayoutDashboard, Receipt, Settings, Wallet } from 'lucide-react';
import { AccountsPage } from '../pages/AccountsPage';
import { BusinessPage } from '../pages/BusinessPage';
import { DashboardPage } from '../pages/DashboardPage';
import { InvoicesPage } from '../pages/InvoicesPage';
import { PlanningPage } from '../pages/PlanningPage';
import { SettingsPage } from '../pages/SettingsPage';
import { TransactionsPage } from '../pages/TransactionsPage';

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
export const NAV_PAGES: { key: PageKey; label: string; Icon: ComponentType<{ size?: number }> }[] = [
  { key: 'Overview', label: 'Overview', Icon: LayoutDashboard },
  { key: 'Transactions', label: 'Transactions', Icon: Activity },
  { key: 'Accounts', label: 'Accounts', Icon: Wallet },
  { key: 'Business', label: 'Business', Icon: BriefcaseBusiness },
  { key: 'Planning', label: 'Planning', Icon: Car },
  { key: 'Invoices', label: 'Invoices', Icon: Receipt },
  { key: 'Settings', label: 'Settings', Icon: Settings },
];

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
