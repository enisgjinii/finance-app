import { ChevronRight, Receipt, Settings } from 'lucide-react';
import { NAV_PAGES, type PageKey } from '../../app/router';

/** Sidebar shell exactly as the prototype rendered it: brand, workspace, main nav, bottom actions. */
export function Sidebar({ page, onNavigate }: { page: PageKey; onNavigate: (p: PageKey) => void }) {
  return (
    <aside>
      <div className="brand">
        <div className="brandmark">F</div>
        <div>
          <b>Finance</b>
          <span>Enis Gjini B.I.</span>
        </div>
      </div>
      <div className="workspace">
        <span className="avatar">EG</span>
        <span>Personal workspace</span>
        <ChevronRight size={14} />
      </div>
      <nav>
        {NAV_PAGES.map(({ key, label, Icon }) => (
          <button className={page === key ? 'active' : ''} onClick={() => onNavigate(key)} key={label}>
            <Icon size={17} />
            {label}
          </button>
        ))}
      </nav>
      <div className="sidebar-bottom">
        <button onClick={() => onNavigate('Invoices')}>
          <Receipt size={17} />
          Invoices
        </button>
        <button onClick={() => onNavigate('Settings')}>
          <Settings size={17} />
          Settings
        </button>
      </div>
    </aside>
  );
}
