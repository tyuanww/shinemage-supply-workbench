import type { DashboardQuery } from '../../features/performance/index.js';
import { scheduleRiskPath } from '../../features/progress/index.js';

export function coordinationAnalysisPath(query: DashboardQuery, view: 'suppliers' | 'buyers'): string {
  const params = analysisParams(query);
  params.set('view', view);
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
