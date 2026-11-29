import {
  BuyerLoadDashboardSchema,
  SupplierDashboardSchema,
  type BuyerLoadRow,
  type SupplierKpiRow,
} from '@sw/contracts';
import type { LocalDate } from '@sw/domain';
import { apiGetWithSignal } from '../../shared/api/client.js';
import type { BuyerInput } from './model/buyers.js';
import type { DashboardLane } from './model/query.js';
import type { SupplierInput, WeekInput } from './model/suppliers.js';

export type LoadDashboardInput = {
  readonly view: 'suppliers' | 'buyers';
  readonly from: LocalDate;
  readonly to: LocalDate;
  readonly lane: DashboardLane;
};

export type DashboardLoad = {
  readonly view: 'suppliers';
  readonly suppliers: readonly SupplierInput[];
  readonly supplierUnassigned?: ReturnType<typeof SupplierDashboardSchema.parse>['unassigned'];
} | {
  readonly view: 'buyers';
  readonly buyers: readonly BuyerInput[];
  readonly buyerLane: DashboardLane;
  readonly unassignedExceptions: number | null;
};

export function loadDashboard(input: LoadDashboardInput & { readonly view: 'suppliers' }, signal?: AbortSignal): Promise<Extract<DashboardLoad, { view: 'suppliers' }>>;
export function loadDashboard(input: LoadDashboardInput & { readonly view: 'buyers' }, signal?: AbortSignal): Promise<Extract<DashboardLoad, { view: 'buyers' }>>;
export function loadDashboard(input: LoadDashboardInput, signal?: AbortSignal): Promise<DashboardLoad>;
export async function loadDashboard(input: LoadDashboardInput, signal?: AbortSignal): Promise<DashboardLoad> {
  const query = apiQuery(input);
  if (input.view === 'suppliers') {
    const dashboard = await apiGetWithSignal({ path: `/api/v1/dashboard/suppliers?${query}`, schema: SupplierDashboardSchema, ...(signal === undefined ? {} : { signal }) });
    return { view: 'suppliers', suppliers: dashboard.rows.map(supplierInput), supplierUnassigned: dashboard.unassigned };
  }
  const dashboard = await apiGetWithSignal({ path: `/api/v1/dashboard/buyers?${query}`, schema: BuyerLoadDashboardSchema, ...(signal === undefined ? {} : { signal }) });
  return { view: 'buyers', buyers: dashboard.rows.map(buyerInput), buyerLane: input.lane, unassignedExceptions: dashboard.unassignedExceptions };
}

function apiQuery(input: LoadDashboardInput): string {
  const params = new URLSearchParams({ from: input.from, to: input.to });
  if (input.lane !== 'all') params.set('lane', input.lane);
  return params.toString();
}

function supplierInput(row: SupplierKpiRow): SupplierInput {
  return {
    partyId: row.partyId,
    displayName: row.displayName,
    dueBatches: row.dueBatches,
    onTime: row.onTime,
    averageDelayDays: row.averageDelayDays,
    overdueNow: row.overdueNow,
    dateChanges: row.dateChanges,
    noteReturnDays: row.noteReturnDays,
    openExceptions: row.openExceptions,
    weekly: row.weekly.map(weekInput),
  };
}

function weekInput(week: SupplierKpiRow['weekly'][number]): WeekInput {
  return { weekStart: week.weekStart, rate: week.rate, n: week.n };
}

function buyerInput(row: BuyerLoadRow): BuyerInput {
  return {
    buyerId: row.buyer.id,
    name: row.buyer.name,
    openLines: row.openLines,
    openBatches: row.openBatches,
    overdue: row.overdue,
    dueToday: row.dueToday,
    missingDate: row.missingDate,
    openExceptions: row.openExceptions,
    followUpsInPeriod: row.followUpsInPeriod,
  };
}
