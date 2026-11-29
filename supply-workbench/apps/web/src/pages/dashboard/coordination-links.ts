import type { DashboardQuery, DashboardView } from '../../features/performance/index.js';
import { scheduleRiskPath } from '../../features/progress/index.js';

export type CoordinationView = Exclude<DashboardView, 'project'>;

export const COORDINATION_VIEW_LABELS: Readonly<Record<CoordinationView, string>> = {
  stuck: '协调总览',
  suppliers: '供应商表现',
  buyers: '采购负荷',
};

export function coordinationViewOf(raw: string | null): CoordinationView {
  return raw === 'suppliers' || raw === 'buyers' ? raw : 'stuck';
}

export function coordinationViewPath(query: DashboardQuery, view: CoordinationView): string {
  const params = analysisParams(query);
  if (view !== 'stuck') params.set('view', view);
  return `/dashboard?${params}`;
}

export function buyerOverduePath(query: DashboardQuery, buyerId: string): string {
  const params = analysisParams(query);
  params.set('view', 'buyers');
  params.set('buyerOverdue', buyerId);
  return `/dashboard?${params}`;
}

export function supplierOverduePath(query: DashboardQuery, supplierPartyId: string): string {
  const params = analysisParams(query);
  params.set('card', 'overdue');
  params.set('supplierPartyId', supplierPartyId);
  return `/dashboard?${params}`;
}

export function supplierOrdersPath(query: DashboardQuery, supplierPartyId: string): string {
  const params = new URLSearchParams({ supplierPartyId });
  if (query.lane !== 'all') params.set('lane', query.lane);
  return `/lines?${params}`;
}

export function coordinationSchedulePath(query: DashboardQuery, risk?: 'blocked' | 'overdue'): string {
  const params = periodParams(query);
  if (risk !== undefined) params.set('risk', risk);
  return scheduleRiskPath(params);
}

function analysisParams(query: DashboardQuery): URLSearchParams {
  const params = periodParams(query);
  if (query.lane !== 'all') params.set('lane', query.lane);
  return params;
}

function periodParams({ preset, from, to }: DashboardQuery): URLSearchParams {
  return new URLSearchParams({ preset, from, to });
}
