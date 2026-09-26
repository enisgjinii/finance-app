/** Shimmer placeholder block used while real data loads — mirrors final card/row geometry. */
import type { CSSProperties } from 'react';

export function Skeleton({ w = '100%', h = 16, r = 8, style }: { w?: number | string; h?: number | string; r?: number; style?: CSSProperties }) {
  return <span aria-hidden className="skeleton" style={{ width: w, height: h, borderRadius: r, ...style }} />;
}

/** Dashboard-shaped skeleton: hero, metric row, two panels, transaction list. */
export function DashboardSkeleton() {
  return (
    <div className="skeleton-scope" aria-busy="true">
      <div className="sk-hero" />
      <div className="sk-tabs"><Skeleton w={230} h={28} r={14} /></div>
      <div className="metric-grid">
        {[0, 1, 2, 3].map((i) => (
          <div className="sk-metric" key={i}>
            <Skeleton w={110} h={10} />
            <Skeleton w="60%" h={24} r={6} />
            <Skeleton w={140} h={10} />
          </div>
        ))}
      </div>
      <div className="content-grid">
        <div className="sk-panel" />
        <div className="sk-panel" />
      </div>
      <div className="sk-list">
        {[0, 1, 2, 3, 4].map((i) => (
          <div className="sk-row" key={i}>
            <Skeleton w={31} h={31} r={8} />
            <div style={{ flex: 1, display: 'grid', gap: 5 }}>
              <Skeleton w={`${45 + ((i * 13) % 30)}%`} h={12} />
              <Skeleton w={`${30 + ((i * 17) % 25)}%`} h={9} />
            </div>
            <Skeleton w={70} h={12} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** N uniform placeholder rows for list panels (transactions, accounts grid, budgets). */
export function SkeletonRows({ count = 5, h = 55, gap = 10 }: { count?: number; h?: number; gap?: number }) {
  return (
    <div className="skeleton-scope" aria-busy="true" style={{ display: 'grid', gap, marginTop: 14 }}>
      {Array.from({ length: count }, (_, i) => (
        <div className="sk-row" key={i} style={{ height: h }}>
          <Skeleton w={31} h={31} r={8} />
          <div style={{ flex: 1, display: 'grid', gap: 5 }}>
            <Skeleton w={`${50 + ((i * 11) % 25)}%`} h={12} />
            <Skeleton w="30%" h={9} />
          </div>
          <Skeleton w={64} h={12} />
        </div>
      ))}
    </div>
  );
}

/** Generic panel-shaped placeholder for secondary sections (analytics, forecast). */
export function SkeletonPanel({ height = 180 }: { height?: number }) {
  return (
    <div className="sk-panel" style={{ height }} aria-busy="true" />
  );
}
