import type { KpiInput, Lane } from '@sw/domain';
import type { PerformanceFacts, PerformanceReadModel, PerformanceView } from '../../ports/performance-read-model.js';
import type { PeriodQuery } from '../views.js';

export async function loadScoped(performance: PerformanceReadModel, input: PeriodQuery & { readonly view?: PerformanceView }): Promise<PerformanceFacts> {
  const { view = 'metrics', ...query } = input;
  const facts = await performance.load(query, view);
  return {
    ...facts,
    kpi: {
      ...facts.kpi,
      from: query.from,
      to: query.to,
      batches: byLane(facts.kpi.batches, query.lane),
      lines: byLane(facts.kpi.lines, query.lane),
    },
  };
}

export function byLane<T extends { readonly lane?: Lane }>(rows: readonly T[], lane: Lane | undefined): readonly T[] {
  return lane === undefined ? rows : rows.filter((row) => row.lane === lane);
}

export function scopedBatches(kpi: KpiInput, partyId: string): KpiInput {
  return { ...kpi, batches: kpi.batches.filter((batch) => batch.supplierPartyId === partyId) };
}
