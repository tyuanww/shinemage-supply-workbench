import { CalendarDays } from 'lucide-react';
import { WorkItemStatusTag } from '../../features/plan/index.js';
import { ownerText, workItemSourceLabel, type WorkItem } from '../../features/today/index.js';
import { planningTaskKinds } from './planning-kind-filter.js';
import type { PlanningRow } from './planning-rows.js';

export function PlanningTaskSummary({ row, item }: { readonly row: PlanningRow; readonly item: WorkItem }) {
  const { icon: Icon, label } = planningTaskKinds[item.kind];
  const details = [label, workItemSourceLabel(item.source), item.supplierName, item.factoryName].filter(Boolean);
  return <span className="planning-task-summary">
    <span className="planning-task-identity">
      <Icon size={17} aria-hidden="true" />
      <span><strong>{row.title}</strong><span className="planning-row-meta">{details.join(' · ')}</span></span>
    </span>
    <span className="planning-task-owner" aria-label={`负责人 ${ownerText(item)}`}>{ownerText(item)}</span>
    <span className="planning-task-date"><CalendarDays size={14} aria-hidden="true" />{row.when}</span>
    <span className="planning-task-state"><WorkItemStatusTag status={item.status} />
      {row.bar !== null && row.bar.label !== row.status.label ? <span className="planning-warning">{row.bar.label}</span> : null}
    </span>
  </span>;
}
