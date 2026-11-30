import { Button } from 'antd';
import { ChevronRight, PackageSearch } from 'lucide-react';
import { useState } from 'react';
import { useCan } from '../../shared/actor.js';
import type { WorkItemStatus } from '../../features/today/index.js';
import { issueOwner } from './issue-map-record.js';
import type { OpenPlanningOrder } from './planning-order-results.js';
import { PlanningDashboardRail, type DashboardEvent } from './planning-dashboard-rail.js';
import { linkedLine, type PlanningGroup, type PlanningRow } from './planning-rows.js';

export function dashboardRows(groups: readonly PlanningGroup[]) {
  return [...new Map(groups.flatMap(({ rows }) => rows.map((row) => [row.id, row] as const))).values()];
}

export function OrderDashboardRail({ rows, open }: { readonly rows: readonly PlanningRow[]; readonly open: OpenPlanningOrder }) {
  const events: DashboardEvent[] = [];
  const statuses: WorkItemStatus[] = [];
  for (const row of rows) {
    const source = row.source;
    if (source.kind === 'batch') {
      const date = source.batch.timelineConfirmed;
      if (date !== null) events.push({ id: row.id, title: row.title, detail: '采购确认交期', date });
    } else {
      const item = source.kind === 'task' ? source.item : source.node;
      statuses.push(item.status);
      events.push({ id: row.id, title: row.title, detail: source.kind === 'development' ? '节点要求日' : '排期截止', date: item.plannedEnd });
    }
  }
  return <PlanningDashboardRail events={events.sort((left, right) => left.date.localeCompare(right.date))}
    leading={<DashboardOrders rows={rows} open={open} />}
    eventTitle="交付与任务日程" statusTitle="任务与节点状态" statuses={statuses} people={rows.flatMap(({ source }) => issueOwner(source) ?? [])} />;
}

function orderOf({ source, orderIdentity }: PlanningRow) {
  if (source.kind === 'development') return null;
  const id = source.kind === 'batch' ? source.batch.orderLineId : linkedLine(source.item);
  if (id === null) return null;
  const fallback = source.kind === 'batch' ? source.batch.orderName : null;
  return { id, name: orderIdentity?.product ?? fallback, po: orderIdentity?.po };
}

function relatedOrders(rows: readonly PlanningRow[]) {
  const orders = new Map<string, { name: string | null; po: string | null; count: number }>();
  for (const row of rows) {
    const order = orderOf(row);
    if (order === null) continue;
    const existing = orders.get(order.id);
    if (existing) {
      existing.count++;
      existing.name ??= order.name;
      existing.po ??= order.po ?? null;
    } else orders.set(order.id, { name: order.name, po: order.po ?? null, count: 1 });
  }
  return orders;
}

function DashboardOrders({ rows, open }: { readonly rows: readonly PlanningRow[]; readonly open: OpenPlanningOrder }) {
  const [isExpanded, setExpanded] = useState(false);
  const canReadOrders = useCan('data.read');
  const orders = relatedOrders(rows);
  if (!canReadOrders || orders.size === 0) return null;
  const shown = [...orders].slice(0, isExpanded ? undefined : 4);
  return <section className="workbench-surface dashboard-records" aria-label="排期订单">
    <header><h3>排期订单 <small>{orders.size} 笔</small></h3>{orders.size > 4 ? <Button type="link" aria-expanded={isExpanded} onClick={() => setExpanded(!isExpanded)}>{isExpanded ? '收起订单' : '展开全部订单'}</Button> : null}</header>
    <ul className="dashboard-record-list">{shown.map(([id, order]) => {
      const trigger = `planning-dashboard-order:${id}`;
      const label = order.name ?? order.po ?? '成品订单';
      return <li key={id}>
        <Button type="link" id={trigger} aria-label={`查看订单排期 ${label}`} onClick={() => open(id, trigger)}>
          <PackageSearch size={16} aria-hidden="true" /><strong>{label}</strong><ChevronRight size={16} aria-hidden="true" />
        </Button>
        <div className="dashboard-record-meta">{order.po !== null && order.po !== label ? <span>{order.po}</span> : null}
          <span>{order.count} 条排期</span></div>
      </li>;
    })}</ul>
  </section>;
}
