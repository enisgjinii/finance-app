import { FileText, Plus } from 'lucide-react';
import type { PageProps } from '../app/router';

export function InvoicesPage({ onAdd }: PageProps) {
  return (
    <section className="page">
      <div className="page-title">
        <div>
          <span className="label">Business documents</span>
          <h2>Invoices</h2>
        </div>
        <button className="primary" onClick={onAdd}>
          <Plus size={17} />
          Create invoice
        </button>
      </div>
      <div className="empty-state">
        <FileText size={28} />
        <h2>Invoice workspace ready</h2>
        <p>Create professional EUR or USD invoices for your clients. Payment status will link back to transactions.</p>
        <button className="primary" onClick={onAdd}>
          <Plus size={16} />
          Create first invoice
        </button>
      </div>
    </section>
  );
}
