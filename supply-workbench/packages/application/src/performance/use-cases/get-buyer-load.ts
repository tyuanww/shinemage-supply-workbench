import { buyerLoads, unassignedOpenExceptionCount, type BuyerLoad, type Lane } from '@sw/domain';
import type { GetBuyerLoad, GetBuyerLoadDeps } from '../boundary.js';
import type { BuyerLoadRow } from '../views.js';
import type { PerformanceFacts } from '../../ports/performance-read-model.js';
import { loadScoped } from './scope.js';
import { authorize } from '../../shared/authorize.js';

export const makeGetBuyerLoad =
  (deps: GetBuyerLoadDeps): GetBuyerLoad =>
  async (input, actor) => {
    authorize(actor, 'dashboard.read');
    const facts = await loadScoped(deps.performance, { ...input, view: 'buyers' });
    return {
      rows: buyerLoadRows(facts, input.lane),
      unassignedExceptions: input.lane === undefined ? unassignedOpenExceptionCount(facts.kpi) : null,
    };
  };

export function buyerLoadRows(facts: Pick<PerformanceFacts, 'kpi' | 'followUps' | 'buyerNames' | 'buyerIds'>, lane?: Lane): BuyerLoadRow[] {
  const followUps = lane === undefined ? facts.followUps : [];
  const loads = buyerLoads({ ...facts.kpi, buyerIds: facts.buyerIds }, followUps);
  return loads.map((load) => toRow({ load, names: facts.buyerNames, lane }));
}

function toRow({ load, names, lane }: { readonly load: BuyerLoad; readonly names: Readonly<Record<string, string>>; readonly lane: Lane | undefined }): BuyerLoadRow {
  return {
    buyer: { id: load.buyerUserId, name: names[load.buyerUserId] ?? null },
    openLines: load.openLines,
    openBatches: load.openBatches,
    overdue: load.overdue,
    dueToday: load.dueToday,
    missingDate: load.missingDate,
    openExceptions: lane === undefined ? load.openExceptions : null,
    followUpsInPeriod: lane === undefined ? load.followUps : null,
  };
}
