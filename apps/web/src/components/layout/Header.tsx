import { Command, Menu, Plus, Search } from 'lucide-react';
import { todayLine } from '../../lib/format';

export function Header({
  page,
  query,
  onQueryChange,
  onAdd,
}: {
  page: string;
  query: string;
  onQueryChange: (value: string) => void;
  onAdd: () => void;
}) {
  return (
    <header>
      <button className="mobile-menu">
        <Menu />
      </button>
      <div>
        <p className="eyebrow">{todayLine()}</p>
        <h1>{page === 'Overview' ? 'Good morning, Enis.' : page}</h1>
      </div>
      <div className="header-actions">
        <div className="search">
          <Search size={16} />
          <input aria-label="Global search" value={query} onChange={(e) => onQueryChange(e.target.value)} placeholder="Search" />
          <kbd>⌘ K</kbd>
        </div>
        <button className="icon-btn" title="Command menu">
          <Command size={17} />
        </button>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          <span>Add transaction</span>
        </button>
      </div>
    </header>
  );
}
