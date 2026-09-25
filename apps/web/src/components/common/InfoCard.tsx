import type { ReactNode } from 'react';
import { Plus } from 'lucide-react';
import { motion } from 'framer-motion';

export function InfoCard({ label, value, detail, icon }: { label: string; value: string; detail: string; icon: ReactNode }) {
  return (
    <motion.div className="info-card" whileHover={{ y: -3 }}>
      <div className="metric-icon">{icon}</div>
      <span className="label">{label}</span>
      <strong>{value}</strong>
      <small>{detail}</small>
    </motion.div>
  );
}

export function PageTitle({ eyebrow, title, action, onClick }: { eyebrow: string; title: string; action?: string; onClick?: () => void }) {
  return (
    <div className="page-title">
      <div>
        <span className="label">{eyebrow}</span>
        <h2>{title}</h2>
      </div>
      {action && (
        <button className="primary" onClick={onClick}>
          <Plus size={17} />
          {action}
        </button>
      )}
    </div>
  );
}
