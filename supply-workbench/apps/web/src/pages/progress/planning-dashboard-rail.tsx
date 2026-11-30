import { Activity, Ban, ChartNoAxesColumn, CircleCheck, CircleDashed, CirclePause, Clock3, UsersRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { workItemStatusLabel, workItemStatusTone, type WorkItemStatus } from '../../features/today/index.js';
import { formatTableDate } from '../../shared/ui/format.js';
import { statusColor } from '../../theme/tokens.js';
import { PersonInitial, type IssuePerson } from './issue-map-record.js';
import './planning-dashboard.css';

export type DashboardEvent = {
  readonly id: string; readonly title: string; readonly detail: string; readonly date: string;
};

type RailProps = {
  readonly eventTitle: string;
  readonly events: readonly DashboardEvent[];
  readonly people: readonly IssuePerson[];
  readonly statuses: readonly WorkItemStatus[];
  readonly statusTitle: string;
  readonly leading?: ReactNode;
  readonly children?: ReactNode;
};

export function PlanningDashboardRail({ eventTitle, events, people, statuses, statusTitle, leading, children }: RailProps) {
  const now = new Date();
  const members = [...new Map(people.map((item) => [item.id, item])).values()];
  return <aside className="planning-dashboard-rail" aria-label="排期摘要">
    {leading}
    <section className="workbench-surface dashboard-panel">
      <h3><Activity size={18} />{eventTitle}</h3>
      {events.length === 0 ? <p>当前范围暂无记录</p> : <ol className="dashboard-activity">{events.slice(0, 4).map((event) =>
        <li key={event.id}><span><strong>{event.title}</strong><small>{event.detail}</small></span>
          <time dateTime={event.date}>{formatTableDate({ iso: event.date, now })}</time></li>)}</ol>}
    </section>
    <section className="workbench-surface dashboard-panel">
      <h3><UsersRound size={18} />负责人 <small>{members.length} 人</small></h3>
      {members.length === 0 ? <p>当前范围暂无已分配负责人</p> : <ul className="dashboard-people">{members.map(({ id, name }) =>
        <li key={id}><PersonInitial name={name ?? '？'} /><span>{name ?? '姓名待核对'}</span></li>)}</ul>}
    </section>
    <StatusPanel statuses={statuses} title={statusTitle} />
    {children}
  </aside>;
}

const statusIcons = { planned: CircleDashed, in_progress: Clock3, blocked: CirclePause, done: CircleCheck, cancelled: Ban };

function StatusPanel({ statuses, title }: { readonly statuses: readonly WorkItemStatus[]; readonly title: string }) {
  const counts = new Map<WorkItemStatus, number>();
  for (const status of statuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  const entries = (['planned', 'in_progress', 'blocked', 'done', 'cancelled'] as const).flatMap((status) => {
    const count = counts.get(status);
    return count === undefined ? [] : [{ status, count, Icon: statusIcons[status], color: statusColor[workItemStatusTone(status)].text }];
  });
  return <section className="workbench-surface dashboard-panel">
    <h3><ChartNoAxesColumn size={18} />{title}<small>{statuses.length} 项</small></h3>
    {entries.length === 0 ? <p>当前范围暂无事项</p> : <>
      <div className="dashboard-status-strip" aria-hidden="true">{entries.map(({ status, count, color }) =>
        <span key={status} style={{ flexGrow: count, background: color }} />)}</div>
      <ul className="dashboard-status-list">{entries.map(({ status, count, color, Icon }) =>
        <li key={status}><Icon size={14} color={color} aria-hidden="true" />{workItemStatusLabel(status)}<strong>{count}</strong></li>)}</ul>
    </>}
  </section>;
}
