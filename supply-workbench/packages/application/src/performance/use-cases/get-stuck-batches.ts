import {
  hasUnshippedBatch,
  isBatchNoteMissing,
  isCurrentlyOverdue,
  needsBatchFulfillmentReview,
  stuckBucket,
  stuckCountsByStage,
  type StuckCause,
} from '@sw/domain';
import type { StuckCandidate, StuckDetail, StuckSnapshot } from '../../ports/stuck-read-model.js';
import { authorize } from '../../shared/authorize.js';
import { byBatchId } from '../../shared/batch-order.js';
import { stuckRows } from '../../shared/stuck-rows.js';
import type { GetStuckBatches, GetStuckBatchesDeps } from '../boundary.js';
import type { StuckDashboard, StuckItem, StuckQuery } from '../views.js';

const PAGE_SIZE = 50;

const matchesCause = {
  missing_owner: (batch) => batch.buyerUserId === null,
  missing_factory: (batch) => !batch.factoryLinked,
  supplier_pending: (batch) => batch.supplierAliasPending,
  missing_date: (batch) => batch.dateBuyerConfirmed === null,
  exception_open: (batch) => batch.exceptionOpen,
  aged_15: (batch) => stuckBucket(batch.daysInStage) === '15+',
  bom_missing: (batch) => batch.bomMissing,
  factory_demand_unlinked: (batch) => batch.factoryUnlinked,
} satisfies Record<StuckCause, (batch: StuckCandidate) => boolean>;

export const makeGetStuckBatches =
  ({ performance }: GetStuckBatchesDeps): GetStuckBatches =>
  async (input, actor) => {
    authorize(actor, 'dashboard.read');
    return performance.withStuckSnapshot(input, (snapshot) => dashboardOf(snapshot, input));
  };

async function dashboardOf(snapshot: StuckSnapshot, query: StuckQuery): Promise<StuckDashboard> {
  const { batches, today } = snapshot;
  const { kpis, scoped } = selectBatches(snapshot, query);
  const matched = query.cause === undefined ? scoped : scoped.filter(matchesCause[query.cause]);
  const total = matched.length;
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const offset = (page - 1) * PAGE_SIZE;
  const selected = matched.sort(byDays).slice(offset, offset + PAGE_SIZE);
  return {
    asOf: today,
    kpis,
    distribution: stuckRows(stuckCountsByStage(batches, (batch) => batch.daysInStage)),
    causeCounts: causeCountsOf(scoped),
    total,
    page,
    pageSize: PAGE_SIZE,
    items: await pageItems(snapshot, selected),
  };
}

function selectBatches({ batches, today }: StuckSnapshot, query: StuckQuery) {
  const kpis = { openBatches: batches.length, overdue: 0, awaitingDate: 0, shippedNotReceived: 0 };
  const scoped: StuckCandidate[] = [];
  for (const batch of batches) {
    const isOverdue = isCurrentlyOverdue(batch, today);
    if (isOverdue) kpis.overdue++;
    if (batch.status === 'awaiting_date') kpis.awaitingDate++;
    if (batch.inTransit) kpis.shippedNotReceived++;
    if (query.card === 'overdue' && !isOverdue) continue;
    if (query.card === 'in_transit' && !batch.inTransit) continue;
    if (matchesStage(batch, query)) scoped.push(batch);
  }
  return { kpis, scoped };
}

function matchesStage(batch: StuckCandidate, query: StuckQuery): boolean {
  return (query.stage === undefined || batch.status === query.stage)
    && (query.bucket === undefined || stuckBucket(batch.daysInStage) === query.bucket);
}

function causeCountsOf(batches: readonly StuckCandidate[]): StuckDashboard['causeCounts'] {
  const count = (cause: StuckCause) => batches.reduce((total, batch) => total + Number(matchesCause[cause](batch)), 0);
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

async function pageItems(snapshot: StuckSnapshot, selected: readonly StuckCandidate[]): Promise<StuckItem[]> {
  if (selected.length === 0) return [];
  const details = await snapshot.details(selected.map((batch) => batch.batchId));
  return selected.map((batch) => {
    const detail = details.get(batch.batchId);
    if (detail === undefined) throw new Error('当前快照缺少卡点批次明细');
    return itemOf(batch, detail);
  });
}

function itemOf(batch: StuckCandidate, detail: StuckDetail): StuckItem {
  return {
    batchId: batch.batchId,
    batchSeq: detail.seq,
    orderLineId: detail.orderLineId,
    stage: batch.status,
    daysInStage: batch.daysInStage,
    poRaw: detail.poRaw,
    nameRaw: detail.nameRaw,
    waitingOn: waitingOf(batch, detail),
    fulfillment: detail.fulfillment,
    buyer: batch.buyerUserId === null ? null : { id: batch.buyerUserId, name: detail.buyerName },
    dateBuyerConfirmed: batch.dateBuyerConfirmed,
    factoryLinked: batch.factoryLinked,
    factoryUnlinked: batch.factoryUnlinked,
    exceptionOpen: batch.exceptionOpen,
    supplierAliasPending: batch.supplierAliasPending,
    bomMissing: batch.bomMissing,
  };
}

function waitingOf(batch: StuckCandidate, detail: StuckDetail): StuckItem['waitingOn'] {
  const internal = { kind: 'internal', partyId: null, displayName: null } satisfies StuckItem['waitingOn'];
  if (hasUnshippedBatch({ status: batch.status, isLineCancelled: detail.isLineCancelled, fulfillment: detail.fulfillment })) {
    return {
      kind: 'supplier', partyId: detail.supplierPartyId, displayName: detail.supplierName?.trim() || null,
      reason: batch.dateBuyerConfirmed === null ? 'supplier_date' : 'supplier_shipment',
    };
  }
  if (isBatchNoteMissing({ status: batch.status, noteStatus: detail.noteStatus })) return { ...internal, reason: 'internal_note' };
  if (needsBatchFulfillmentReview(detail.fulfillment)) return { ...internal, reason: 'internal_review' };
  if (batch.inTransit) {
    return { kind: 'receiver', partyId: detail.receiverPartyId, displayName: detail.receiverName?.trim() || null, reason: 'receiver_arrival' };
  }
  return internal;
}

function byDays(left: StuckCandidate, right: StuckCandidate): number {
  return right.daysInStage - left.daysInStage || byBatchId(left, right);
}
