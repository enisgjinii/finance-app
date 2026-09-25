import type { ReactNode } from 'react';
import { motion } from 'framer-motion';

export function Metric({
  label,
  value,
  sub,
  icon,
  positive,
  accent,
}: {
  label: string;
  value: string;
  sub: string;
  icon: ReactNode;
  positive?: boolean;
  accent?: boolean;
}) {
  return (
    <motion.div whileHover={{ y: -3 }} className={`metric ${accent ? 'accent' : ''}`}>
      <div className="metric-icon">{icon}</div>
      <span className="label">{label}</span>
      <strong>{value}</strong>
      <small className={positive ? 'green' : ''}>{sub}</small>
    </motion.div>
  );
}
