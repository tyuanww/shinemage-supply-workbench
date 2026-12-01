import { CheckOutlined } from '@ant-design/icons';
import { Button } from 'antd';
import { Link, type LinkProps } from 'react-router';
import type { AriaAttributes, ReactNode, Ref } from 'react';
import { statusColor } from '../../theme/tokens.js';
import { formatQuantity } from './format.js';
import './metric-strip.css';

export type MetricTone = 'neutral' | 'danger' | 'warning' | 'attention' | 'info' | 'success';

type MetricDialog = { readonly id: string; readonly isOpen: boolean; readonly trigger: Ref<HTMLButtonElement> };
type MetricAction = { readonly select: () => void; readonly trigger?: Ref<HTMLButtonElement> } & (
  { readonly isActive?: boolean; readonly dialog?: never } | { readonly isActive?: never; readonly dialog: MetricDialog }
);

type MetricLink = Pick<LinkProps, 'to' | 'id' | 'onClick' | 'state'> & { readonly trigger?: Ref<HTMLAnchorElement> };

export type MetricItem = {
  readonly key: string;
  readonly label: string;
  readonly value: number | string;
  readonly unit?: string;
  readonly hint?: string;
  readonly tone?: MetricTone;
  readonly icon?: ReactNode;
} & (
  { readonly action?: MetricAction; readonly link?: never } |
  { readonly action?: never; readonly link: MetricLink }
);

export function MetricStrip({ items, ariaLabel, compact = false }: {
  readonly items: readonly MetricItem[];
  readonly ariaLabel: string;
  readonly compact?: boolean;
}): ReactNode {
  return <div className="metric-strip" data-compact={compact} role="group" aria-label={ariaLabel}>
    {items.map((item) => <MetricCard key={item.key} item={item} />)}
  </div>;
}

function MetricCard({ item }: { readonly item: MetricItem }) {
  const { action } = item;
  const isActive = metricActive(action);
  const tone = item.value === 0 ? 'neutral' : item.tone ?? 'neutral';
  const surface = { className: 'workbench-surface metric-card', 'data-tone': tone };
  const content = <MetricContent item={item} isActive={isActive} />;
  if (item.link !== undefined) {
    const { trigger, ...link } = item.link;
    return <Link {...link} {...surface} ref={trigger}>{content}</Link>;
  }
  return action === undefined ? <div {...surface}>{content}</div> :
    <Button {...surface} type="text" ref={action.trigger ?? action.dialog?.trigger} {...metricButtonSemantics(action)} onClick={action.select}>
      {content}
    </Button>;
}

function metricActive(action: MetricAction | undefined): boolean {
  return (action?.dialog?.isOpen ?? action?.isActive) === true;
}

function MetricContent({ item, isActive }: { readonly item: MetricItem; readonly isActive: boolean }) {
  return <span className="metric-card-content">
    <span className="metric-card-main">
      {item.icon === undefined ? null : <span className="metric-card-icon" aria-hidden="true">{item.icon}</span>}
      <span className="metric-card-reading">
        <span className="metric-card-label">
          {item.label}{isActive ? <> <CheckOutlined aria-hidden="true" /></> : null}
        </span>
        <strong className="metric-card-value">
          {typeof item.value === 'number' ? formatQuantity(item.value) : item.value}
          {item.unit === undefined ? null : <span className="metric-card-unit">{item.unit}</span>}
        </strong>
      </span>
    </span>
    {item.hint === undefined ? null : <span className="metric-card-hint">{item.hint}</span>}
  </span>;
}

function metricButtonSemantics({ dialog, isActive }: MetricAction): AriaAttributes {
  if (dialog === undefined) return { 'aria-pressed': isActive };
  return { 'aria-haspopup': 'dialog', 'aria-expanded': dialog.isOpen, 'aria-controls': dialog.isOpen ? dialog.id : undefined };
}

export function toneColor(tone: MetricTone | undefined): string {
  return statusColor[tone ?? 'neutral'].text;
}
