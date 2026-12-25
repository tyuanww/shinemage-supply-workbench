import { batchFulfillment, daysInStage, isOpenBatch, type KpiBatch } from '../../packages/domain/src/index.js';
import type { BatchLabel, PerformanceFacts, PerformanceReadModel } from '../../packages/application/src/ports/performance-read-model.js';
import type { StuckCandidate, StuckDetail, StuckReadModel } from '../../packages/application/src/ports/stuck-read-model.js';

type Signals = Pick<StuckCandidate, 'factoryLinked' | 'factoryUnlinked' | 'exceptionOpen' | 'supplierAliasPending' | 'bomMissing'>;

export function readModel(loaded: PerformanceFacts, signals: Readonly<Record<string, Partial<Signals>>> = {}): PerformanceReadModel & StuckReadModel {
  const { kpi, batchLabels } = loaded;
  return {
    load: async () => loaded,
    withStuckSnapshot: (scope, read) => {
      const batches: StuckCandidate[] = [];
      const details = new Map<string, StuckDetail>();
      for (const batch of kpi.batches) {
        if (!isOpenBatch(batch.status)) continue;
        if (scope.lane !== undefined && batch.lane !== scope.lane) continue;
        if (scope.supplierPartyId !== undefined && batch.supplierPartyId !== scope.supplierPartyId) continue;
        const label = batchLabels[batch.id];
        batches.push({
          batchId: batch.id, status: batch.status, buyerUserId: batch.buyerUserId, dateBuyerConfirmed: batch.dateBuyerConfirmed,
          daysInStage: daysInStage({ stageChangedAt: batch.statusChangedAt, today: kpi.today, timeZone: kpi.timeZone }),
          inTransit: false, factoryLinked: false, factoryUnlinked: false, exceptionOpen: false, supplierAliasPending: false, bomMissing: false,
          ...signals[batch.id],
        });
        details.set(batch.id, detailOf(batch, label));
      }
      return read({ today: kpi.today, batches, details: async () => details });
    },
  };
}

function detailOf(batch: KpiBatch, label: BatchLabel | undefined): StuckDetail {
  return {
    orderLineId: label?.orderLineId ?? batch.id, seq: label?.seq ?? 1, poRaw: label?.poRaw ?? null, nameRaw: label?.nameRaw ?? null,
    buyerName: null, supplierPartyId: batch.supplierPartyId, supplierName: null, receiverPartyId: batch.receiverPartyId ?? 'warehouse',
    receiverName: null, isLineCancelled: false, noteStatus: 'missing',
    fulfillment: batchFulfillment({ batch: { plannedQty: 1, plannedUnit: '件' }, shipments: [], receipts: [] }),
  };
}
