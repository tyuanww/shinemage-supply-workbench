import { Button, Tooltip } from 'antd';
import { CalendarDays, Package } from 'lucide-react';
import { brand, statusColor } from '../../theme/tokens.js';
import type { PlanningRow, PlanningSource } from './planning-rows.js';

export type IssuePerson = { readonly id: string; readonly name: string | null };

export function issueOwner(source: PlanningSource): IssuePerson | null {
  if (source.kind === 'task') return person(source.item.ownerUserId, source.item.ownerName);
  if (source.kind === 'development') return person(source.node.ownerUserId, source.node.ownerName);
  if (source.batch.kind === 'order') return source.batch.facts.owner;
  return person(source.batch.node.node.buyerUserId, source.batch.owner);
}

function person(id: string | null, name: string | null): IssuePerson | null {
  return id === null ? null : { id, name };
}

export function PersonInitial({ name }: { readonly name: string }) {
  return <span className="issue-person-initial" aria-hidden="true">{Array.from(name.trim())[0]}</span>;
}

function intervalSummary(row: PlanningRow, bar: NonNullable<PlanningRow['bar']>) {
  const source = row.source;
  if (source.kind === 'batch') return { range: row.when, caption: bar.label };
  const item = source.kind === 'task' ? source.item : source.node;
  const range = `${item.plannedStart} 至 ${item.plannedEnd}`;
  const caption = `${row.status.label} · ${item.plannedStart.slice(5)} 至 ${item.plannedEnd.slice(5)}`;
  return { range, caption };
}

function intervalColor(tone: keyof typeof statusColor) {
  return tone === 'neutral' ? { bg: brand[100], border: brand[300] } : statusColor[tone];
}

export function IssueMapInterval({ id, row, bar, onOpen, warningId, compactLabel }: {
  readonly id: string; readonly row: PlanningRow; readonly bar: NonNullable<PlanningRow['bar']>; readonly onOpen: () => void; readonly warningId: string;
  readonly compactLabel: string | null;
}) {
  const owner = issueOwner(row.source)?.name;
  const isBatch = row.source.kind === 'batch';
  const title = `${row.title} ${bar.label}`;
  const { range, caption } = intervalSummary(row, bar);
  const full = [compactLabel ?? title, range, owner, row.status.label, row.risk].filter(Boolean).join(' · ');
  const tone = intervalColor(isBatch ? 'warning' : row.status.tone);
  const Icon = isBatch ? Package : CalendarDays;
  return <div className="planning-mark-lane issue-interval-lane">
    <Tooltip title={full} trigger={['hover', 'focus']}>
      <Button id={id} type="text" className="planning-interval issue-interval" onClick={onOpen}
        style={{ insetInlineStart: `${bar.leftPercent}%`, width: `${bar.widthPercent}%`, background: tone.bg, borderColor: tone.border }}
        aria-label={compactLabel ?? title} aria-describedby={row.dependencyConflicts?.length ? warningId : undefined}
        data-kind={isBatch ? 'overdue-delivery' : 'plan'} data-cut-start={bar.isCutStart} data-cut-end={bar.isCutEnd} title={full}>
        {owner ? <PersonInitial name={owner} /> : <Icon size={14} aria-hidden="true" />}
        <span className="issue-interval-copy"><strong>{row.title}</strong><small>{caption}</small></span>
      </Button>
    </Tooltip>
  </div>;
}
