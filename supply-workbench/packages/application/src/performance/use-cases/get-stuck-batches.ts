import {
  BATCH_STATUSES,
  currentlyOverdue,
  daysInStage,
  hasUnshippedBatch,
  isBatchNoteMissing,
  isCurrentlyOverdue,
  isOpenBatch,
  needsBatchFulfillmentReview,
  stuckBucket,
  stuckDistribution,
  type BatchStatus,
  type KpiBatch,
  type KpiInput,
  type StuckCause,
} from '@sw/domain';
import type { GetStuckBatches, GetStuckBatchesDeps } from '../boundary.js';
import type { BatchDeliveryFacts, PerformanceFacts } from '../../ports/performance-read-model.js';
import type { NamedPerson, StuckBuckets, StuckDashboard, StuckItem, StuckQuery } from '../views.js';
import { loadScoped, scopedBatches } from './scope.js';
import { authorize } from '../../shared/authorize.js';

const PAGE_SIZE = 50;

const matchesCause = {
  missing_owner: (item) => item.buyer === null,
  missing_factory: (item) => !item.factoryLinked,
  supplier_pending: (item) => item.supplierAliasPending,
  missing_date: (item) => item.dateBuyerConfirmed === null,
  exception_open: (item) => item.exceptionOpen,
  aged_15: (item) => stuckBucket(item.daysInStage) === '15+',
  bom_missing: (item) => item.bomMissing,
  factory_demand_unlinked: (item) => item.factoryUnlinked,
} satisfies Record<StuckCause, (item: StuckItem) => boolean>;

export const makeGetStuckBatches =
  (deps: GetStuckBatchesDeps): GetStuckBatches =>
  async (input, actor) => {
    authorize(actor, 'dashboard.read');
    // K4、K9 看今天仍开放的批次，不按期间裁。期间进供应商和采购负荷。线会裁。
    return dashboardOf(await loadScoped(deps.performance, { ...input, view: 'stuck' }), input);
  };

function dashboardOf(facts: PerformanceFacts, query: StuckQuery): StuckDashboard {
  const kpi = query.supplierPartyId === undefined ? facts.kpi : scopedBatches(facts.kpi, query.supplierPartyId);
  const asOf = kpi.today;
  const inTransit = pendingReceiptBatchIds(kpi, facts.batchDelivery);
  const scoped = kpi.batches
    .filter((batch) => isListed(batch, query.stage)
      && (query.card !== 'overdue' || isCurrentlyOverdue(batch, asOf))
      && (query.card !== 'in_transit' || inTransit.has(batch.id)))
    .map((batch) => itemOf(batch, facts))
    .filter((item) => query.bucket === undefined || stuckBucket(item.daysInStage) === query.bucket);
  const matched = query.cause === undefined ? scoped : scoped.filter(matchesCause[query.cause]);
  const total = matched.length;
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const offset = (page - 1) * PAGE_SIZE;
  return {
    asOf,
    kpis: kpisOf(kpi, inTransit.size),
    distribution: distributionOf(kpi),
    causeCounts: causeCountsOf(scoped),
    total,
    page,
    pageSize: PAGE_SIZE,
    items: matched.sort(byDays).slice(offset, offset + PAGE_SIZE),
  };
}

function pendingReceiptBatchIds(kpi: KpiInput, deliveries: PerformanceFacts['batchDelivery']): ReadonlySet<string> {
  return new Set(kpi.batches
    .filter((batch) => {
      const quantity = deliveries?.[batch.id]?.fulfillment.inTransitQty;
      return isOpenBatch(batch.status) && typeof quantity === 'number' && quantity > 0;
    })
    .map((batch) => batch.id));
}

function kpisOf(kpi: KpiInput, shippedNotReceived: number): StuckDashboard['kpis'] {
  return {
    openBatches: countStatus(kpi.batches),
    overdue: currentlyOverdue(kpi).numerator,
    awaitingDate: countStatus(kpi.batches, 'awaiting_date'),
    shippedNotReceived,
  };
}

function countStatus(batches: readonly KpiBatch[], status?: BatchStatus): number {
  return batches.filter((batch) => isListed(batch, status)).length;
}

function isListed(batch: KpiBatch, status: BatchStatus | undefined): boolean {
  if (!isOpenBatch(batch.status)) return false;
  return status === undefined || batch.status === status;
}

function distributionOf(kpi: KpiInput): StuckDashboard['distribution'] {
  const table = stuckDistribution(kpi);
  return BATCH_STATUSES.flatMap((stage) => {
    const row = table[stage];
    return row === undefined ? [] : [{ stage, buckets: bucketsOf(row) }];
  });
}

function bucketsOf(row: Record<string, number>): StuckBuckets {
  return {
    '0-3': bucketCount(row, '0-3'),
    '4-7': bucketCount(row, '4-7'),
    '8-14': bucketCount(row, '8-14'),
    '15+': bucketCount(row, '15+'),
  };
}

function bucketCount(row: Record<string, number>, key: string): number {
  const value = row[key];
  return value === undefined ? 0 : value;
}

function causeCountsOf(items: readonly StuckItem[]): StuckDashboard['causeCounts'] {
  const count = (cause: StuckCause): number => items.filter(matchesCause[cause]).length;
  return {
    missing_owner: count('missing_owner'),
    missing_factory: count('missing_factory'),
    supplier_pending: count('supplier_pending'),
    missing_date: count('missing_date'),
    exception_open: count('exception_open'),
    aged_15: count('aged_15'),
    bom_missing: count('bom_missing'),
    factory_demand_unlinked: count('factory_demand_unlinked'),
  };
}

function itemOf(batch: KpiBatch, facts: PerformanceFacts): StuckItem {
  const days = daysInStage({
    stageChangedAt: batch.statusChangedAt,
    today: facts.kpi.today,
    timeZone: facts.kpi.timeZone,
  });
  const label = facts.batchLabels[batch.id];
  const orderLineId = label?.orderLineId ?? null;
  return {
    batchId: batch.id,
    ...(label === undefined ? {} : { batchSeq: label.seq }),
    ...(orderLineId === null ? {} : { orderLineId }),
    stage: batch.status,
    daysInStage: days,
    poRaw: label?.poRaw ?? null,
    nameRaw: label?.nameRaw ?? null,
    ...itemDelivery(batch, facts),
    buyer: person(batch.buyerUserId, facts.buyerNames),
    dateBuyerConfirmed: batch.dateBuyerConfirmed,
    factoryLinked: onOrderLine(orderLineId, facts.linkedFactoryOrderLineIds),
    factoryUnlinked: onOrderLine(orderLineId, facts.unlinkedFactoryOrderLineIds),
    exceptionOpen: onOrderLine(orderLineId, facts.openExceptionOrderLineIds),
    supplierAliasPending: onOrderLine(orderLineId, facts.pendingSupplierAliasOrderLineIds),
    bomMissing: onOrderLine(orderLineId, facts.bomMissingOrderLineIds),
  };
}

function itemDelivery(batch: KpiBatch, facts: PerformanceFacts): Pick<StuckItem, 'waitingOn' | 'fulfillment'> {
  const delivery = facts.batchDelivery?.[batch.id];
  return {
    waitingOn: waitingOf({ batch, delivery, names: facts.partyNames }),
    ...(delivery === undefined ? {} : { fulfillment: delivery.fulfillment }),
  };
}

function onOrderLine(orderLineId: string | null, ids: ReadonlySet<string>): boolean {
  return orderLineId !== null && ids.has(orderLineId);
}

function waitingOf({ batch, delivery, names }: {
  readonly batch: KpiBatch;
  readonly delivery: BatchDeliveryFacts | undefined;
  readonly names: Readonly<Record<string, string>>;
}): StuckItem['waitingOn'] {
  const internal = { kind: 'internal', partyId: null, displayName: null } satisfies StuckItem['waitingOn'];
  if (delivery === undefined) return internal;
  const { fulfillment } = delivery;
  if (hasUnshippedBatch({ ...delivery, status: batch.status })) {
    return {
      kind: 'supplier', partyId: batch.supplierPartyId, displayName: partyName(names, batch.supplierPartyId),
      reason: batch.dateBuyerConfirmed === null ? 'supplier_date' : 'supplier_shipment',
    };
  }
  if (isBatchNoteMissing({ status: batch.status, noteStatus: delivery.noteStatus })) return { ...internal, reason: 'internal_note' };
  if (needsBatchFulfillmentReview(fulfillment)) return { ...internal, reason: 'internal_review' };
  if (fulfillment.inTransitQty !== null && fulfillment.inTransitQty > 0) {
    return { kind: 'receiver', partyId: batch.receiverPartyId, displayName: partyName(names, batch.receiverPartyId), reason: 'receiver_arrival' };
  }
  return internal;
}

function partyName(names: Readonly<Record<string, string>>, id: string | null): string | null {
  return id === null ? null : names[id]?.trim() || null;
}

function person(id: string | null, names: Readonly<Record<string, string>>): NamedPerson | null {
  if (id === null) return null;
  return { id, name: nameOf(names, id) };
}

function nameOf(names: Readonly<Record<string, string>>, id: string): string | null {
  return names[id] ?? null;
}

function byDays(left: StuckItem, right: StuckItem): number {
  if (left.daysInStage !== right.daysInStage) return right.daysInStage - left.daysInStage;
  if (left.batchId === right.batchId) return 0;
  return left.batchId < right.batchId ? -1 : 1;
}
