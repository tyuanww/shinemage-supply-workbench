import { CheckOutlined, RightOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import type { ReactNode } from 'react';
import type { MetricItem } from '../../shared/ui/analytics.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { statusColor } from '../../theme/tokens.js';

export type TodayMetricItem = MetricItem & { readonly icon: ReactNode };

export function TodayMetricStrip({ items, label }: { readonly items: readonly TodayMetricItem[]; readonly label: string }) {
  return <div className="today-metric-grid" role="group" aria-label={label}>
    {items.map((item) => <TodayMetricCard key={item.key} item={item} />)}
  </div>;
}

function TodayMetricCard({ item }: { readonly item: TodayMetricItem }) {
  const { action, tone } = item;
  const accent = tone === undefined || tone === 'neutral' || item.value === 0 ? undefined : statusColor[tone];
  const content = <span className="today-metric-layout">
    <span className="today-metric-icon" aria-hidden="true" style={accent === undefined ? undefined : { color: accent.text, background: accent.bg }}>
      {item.icon}
    </span>
    <span className="today-metric-content">
      <span className="today-metric-label">{item.label}</span>
      <strong className="today-metric-value">{typeof item.value === 'number' ? formatQuantity(item.value) : item.value}<span>{item.unit}</span></strong>
    </span>
    {action === undefined ? null : <span className="today-metric-affordance" aria-hidden="true">{action.isActive ? <CheckOutlined /> : <RightOutlined />}</span>}
  </span>;
  const className = 'workbench-surface today-metric-card';
  return action === undefined ? <div className={className}>{content}</div>
    : <Button color="default" variant="text" className={className} data-current={action.isActive} aria-pressed={action.isActive} onClick={action.select}>{content}</Button>;
}
