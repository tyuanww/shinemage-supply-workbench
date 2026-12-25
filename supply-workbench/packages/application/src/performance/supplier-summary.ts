import { dateChangeCount, openExceptionCount, weeklyOnTime, type EntityId, type KpiInput } from '@sw/domain';
import type { PerformanceFacts } from '../ports/performance-read-model.js';
import { kpiFigures } from '../shared/kpi-figures.js';
import type { SupplierEvents, SupplierKpiRow } from './views.js';

type SupplierFacts = {
  readonly batches: KpiInput['batches'][number][];
  readonly exceptions: KpiInput['exceptions'][number][];
  readonly dateChanges: KpiInput['dateChanges'][number][];
};

function emptyFacts(): SupplierFacts {
  return { batches: [], exceptions: [], dateChanges: [] };
}

function supplierGroup(groups: Map<EntityId, SupplierFacts>, id: EntityId): SupplierFacts {
  const known = groups.get(id);
  if (known !== undefined) return known;
  const facts = emptyFacts();
  groups.set(id, facts);
  return facts;
}

function groupSuppliers(input: KpiInput, supplierIds: readonly EntityId[]) {
  const groups = new Map(supplierIds.map((id) => [id, emptyFacts()] as const));
  const unassigned = emptyFacts();
  for (const batch of input.batches) {
    if (batch.supplierPartyId !== null) supplierGroup(groups, batch.supplierPartyId).batches.push(batch);
  }
  for (const event of input.exceptions) {
    if (event.status !== 'open') continue;
    const id = event.supplierPartyId;
    const target = id == null ? unassigned : supplierGroup(groups, id);
    target.exceptions.push(event);
  }
  for (const change of input.dateChanges) {
    const id = change.supplierPartyId;
    const target = id == null ? unassigned : groups.get(id);
    target?.dateChanges.push(change);
  }
  return { groups, unassigned };
}

export function supplierSummary({ kpi, supplierIds, partyNames }: Pick<PerformanceFacts, 'kpi' | 'supplierIds' | 'partyNames'>): {
  readonly rows: readonly SupplierKpiRow[];
  readonly unassigned: SupplierEvents;
} {
  const { groups, unassigned } = groupSuppliers(kpi, supplierIds);
  const unmatched = { ...kpi, ...unassigned };
  const partyIds = [...groups.keys()].sort();
  return {
    rows: partyIds.map((partyId) => {
      const scoped = { ...kpi, ...groups.get(partyId) };
      return {
        partyId,
        displayName: partyNames[partyId] ?? null,
        ...kpiFigures(scoped),
        weekly: weeklyOnTime(scoped).map(({ weekStart, rate }) => ({ weekStart, rate: rate.value, n: rate.n })),
      };
    }),
    unassigned: { dateChanges: dateChangeCount(unmatched).numerator, openExceptions: openExceptionCount(unmatched).numerator },
  };
}
