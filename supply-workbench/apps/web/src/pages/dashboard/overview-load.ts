import type { ProjectProgress, StuckDashboard } from '@sw/contracts';
import { useCallback } from 'react';
import { loadDashboard, loadStuck, type DashboardLoad, type DashboardQuery } from '../../features/performance/index.js';
import { read } from '../../shared/api/reads.js';
import { isInitialRead, useBoardLoad, type BoardLoad } from './board-load.js';

export type CoordinationOverview = {
  readonly suppliers: BoardLoad<Extract<DashboardLoad, { view: 'suppliers' }>>;
  readonly buyers: BoardLoad<Extract<DashboardLoad, { view: 'buyers' }>>;
  readonly schedule: BoardLoad<ProjectProgress>;
};

type OverviewLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string; readonly reload: () => void }
  | { readonly kind: 'ready'; readonly list: StuckDashboard; readonly summary: CoordinationOverview | undefined; readonly isUpdating: boolean };

export function useOverviewLoad(query: DashboardQuery, { today, canReadOverview, schedule }: {
  readonly today: DashboardQuery['from'];
  readonly canReadOverview: boolean;
  readonly schedule: CoordinationOverview['schedule'];
}): OverviewLoad {
  const { lane, stage, bucket, cause, card, supplierPartyId, page } = query;
  const load = useCallback(
    (signal: AbortSignal) => loadStuck({ from: today, to: today, lane, stage, bucket, cause, card, page,
      ...(supplierPartyId === undefined ? {} : { supplierPartyId }) }, signal),
    [today, lane, stage, bucket, cause, card, supplierPartyId, page],
  );
  const { state, reload } = useBoardLoad(load);
  const summary = useSummaryReads(query, { enabled: canReadOverview, schedule });
  if (state.kind === 'error') return { ...state, reload };
  if (summary !== undefined && Object.values(summary).some(({ state }) => isInitialRead(state))) return { kind: 'loading' };
  const current = state.kind === 'loading' ? state.previous : state;
  if (current?.kind !== 'ready') return { kind: 'loading' };
  return { kind: 'ready', list: current.data, summary, isUpdating: state.kind === 'loading' };
}

export function useOverviewSchedule({ from, to }: DashboardQuery, enabled: boolean): CoordinationOverview['schedule'] {
  const load = useCallback((signal: AbortSignal) => read({ name: 'planProgress', from, to, includeItems: false, signal }), [from, to]);
  return useBoardLoad(load, enabled);
}

function useSummaryReads({ from, to, lane }: DashboardQuery, { enabled, schedule }: {
  readonly enabled: boolean;
  readonly schedule: CoordinationOverview['schedule'];
}): CoordinationOverview | undefined {
  const loadSuppliers = useCallback((signal: AbortSignal) => loadDashboard({ view: 'suppliers', from, to, lane }, signal), [from, to, lane]);
  const loadBuyers = useCallback((signal: AbortSignal) => loadDashboard({ view: 'buyers', from, to, lane }, signal), [from, to, lane]);
  const suppliers = useBoardLoad(loadSuppliers, enabled);
  const buyers = useBoardLoad(loadBuyers, enabled);
  return enabled ? { suppliers, buyers, schedule } : undefined;
}
