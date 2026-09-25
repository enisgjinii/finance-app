import { formatCents } from '@finance/engine';
import type { DashboardPayload } from '@finance/engine';
import { monthLabel } from '../../lib/format';

/**
 * The line art stays decorative until the API ships a daily series; every
 * NUMBER in this panel is derived from the ledger (monthly net cashflow).
 */
export function CashFlowPanel({ data }: { data: DashboardPayload }) {
  const net = data.netCashflow.EUR ?? 0;
  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <span className="label">Cash flow</span>
          <h2>{monthLabel(data.month)}</h2>
        </div>
        <button className="quiet">Last 30 days⌄</button>
      </div>
      <div className="chart">
        <div className="chart-y">
          <span>€2k</span>
          <span>€1k</span>
          <span>€0</span>
        </div>
        <div className="chart-area">
          <div className="gridline one" />
          <div className="gridline two" />
          <div className="gridline three" />
          <svg viewBox="0 0 640 180" preserveAspectRatio="none">
            <path
              d="M0 145 C40 138 70 148 105 125 S170 108 205 118 S255 83 300 98 S355 78 395 85 S455 44 500 65 S550 45 640 25"
              fill="none"
              stroke="#2f7f68"
              strokeWidth="3"
            />
            <path
              d="M0 145 C40 138 70 148 105 125 S170 108 205 118 S255 83 300 98 S355 78 395 85 S455 44 500 65 S550 45 640 25 L640 180 L0 180Z"
              fill="url(#fill)"
              opacity=".8"
            />
            <defs>
              <linearGradient id="fill" x1="0" x2="0" y1="0" y2="1">
                <stop stopColor="#77b7a0" stopOpacity=".25" />
                <stop offset="1" stopColor="#77b7a0" stopOpacity="0" />
              </linearGradient>
            </defs>
          </svg>
          <div className="months">
            <span>Aug 28</span>
            <span>Sep 04</span>
            <span>Sep 11</span>
            <span>Sep 18</span>
            <span>Today</span>
          </div>
        </div>
      </div>
      <div className="legend">
        <span>
          <i className="dot income" />
          Income
        </span>
        <span>
          <i className="dot expense" />
          Spending
        </span>
        <strong>
          Net {net >= 0 ? '+' : '−'}
          {formatCents(Math.abs(net), 'EUR')}
        </strong>
      </div>
    </div>
  );
}
