import { onTimeBatchResults } from '@sw/domain';
import type { GetSupplierPerformance, GetSupplierPerformanceDeps } from '../boundary.js';
import { byBatchId } from '../../shared/batch-order.js';
import type { PerformanceFacts } from '../../ports/performance-read-model.js';
import type { SupplierBatchResult } from '../views.js';
import { byLane, loadScoped, scopedBatches } from './scope.js';
import { authorize } from '../../shared/authorize.js';
import { supplierSummary } from '../supplier-summary.js';

export const makeGetSupplierPerformance =
  (deps: GetSupplierPerformanceDeps): GetSupplierPerformance =>
  async (input, actor) => {
    authorize(actor, 'dashboard.read');
    const facts = await loadScoped(deps.performance, { ...input, view: 'suppliers' });
    if (input.partyId !== undefined) return { rows: [], detail: detailOf(facts, input.partyId) };
    const { kpi, supplierIds, partyNames } = facts;
    return supplierSummary({
      supplierIds,
      partyNames,
      kpi: {
        ...kpi,
        dateChanges: byLane(kpi.dateChanges, input.lane),
        exceptions: byLane(kpi.exceptions, input.lane),
      },
    });
  };

function detailOf(facts: PerformanceFacts, partyId: string): SupplierBatchResult[] {
  return onTimeBatchResults(scopedBatches(facts.kpi, partyId)).map(({ batch, onTime, lastReceivedOn }) => {
    const label = facts.batchLabels[batch.id] ?? { orderLineId: null, poRaw: null, nameRaw: null };
    return {
      batchId: batch.id, orderLineId: label.orderLineId,
      poRaw: label.poRaw, nameRaw: label.nameRaw,
      firstConfirmedDate: batch.firstConfirmedDate, lastReceivedOn, onTime,
    };
  }).sort((left, right) =>
    (left.firstConfirmedDate ?? '').localeCompare(right.firstConfirmedDate ?? '') || byBatchId(left, right));
}
