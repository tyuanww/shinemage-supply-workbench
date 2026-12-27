import { batchFulfillment, localDate } from '../../packages/domain/src/index.js';
import type { TodayReadModel, TodaySnapshot } from '../../packages/application/src/ports/today-read-model.js';
import type { TodayCatalog, TodoBatchSource, TodoLineView } from '../../packages/application/src/today/views.js';

export const today = localDate('2026-10-12');
export const timeZone = 'Asia/Shanghai';

export function source(patch: Partial<TodoBatchSource> = {}): TodoBatchSource {
  return {
    id: 'b1',
    orderLineId: 'line-1',
    isLineCancelled: false,
    ownerUserId: 'buyer-1',
    status: 'confirmed',
    plannedQty: 10,
    dateBuyerConfirmed: localDate('2026-10-10'),
    dateFactoryRequired: null,
    dateSupplierPromised: null,
    receiverPartyId: 'warehouse',
    supplierPartyId: 'supplier',
    overdueDays: 2,
    noteStatus: 'returned',
    lastShippedOn: null,
    lastReceivedOn: null,
    earliestHintDate: null,
    fulfillment: batchFulfillment({ batch: { plannedQty: 10, plannedUnit: '件' }, shipments: [], receipts: [] }),
    ...patch,
  };
}

export function catalog(patch: Partial<TodayCatalog> = {}): TodayCatalog {
  return {
    summarizedUnassigned: 0,
    exceptions: [],
    sources: [source(), source({ id: 'free', orderLineId: 'line-2', ownerUserId: null })],
    lines: [],
    batches: [],
    parties: [],
    ...patch,
  };
}

export function lineView(patch: Partial<TodoLineView> = {}): TodoLineView {
  return {
    id: 'line-1',
    lane: 'finished',
    poRaw: 'PO-9',
    poFormat: 'OTHER',
    nameRaw: '面膜',
    itemCodeRaw: null,
    barcodeRaw: null,
    buyerName: null,
    ...patch,
  };
}

export function readModel(patch: Partial<TodaySnapshot> = {}): TodayReadModel {
  const snapshot: TodaySnapshot = {
    catalog: catalog(), candidates: undefined,
    reviewCounts: { aliases: 1, codes: 0, links: 0, multiName: 0 }, uncommittedImports: [],
    loadFollowUps: async () => new Map(),
    ...patch,
  };
  return {
    withSnapshot: async (_input, read) => read(snapshot),
    loadBadgeInput: async () => ({
      batches: snapshot.catalog.sources,
      exceptions: snapshot.catalog.exceptions,
      reviewCounts: snapshot.reviewCounts,
      uncommittedImports: snapshot.uncommittedImports,
    }),
  };
}
