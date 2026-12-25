import {
  hasUnshippedBatch,
  isBatchNoteMissing,
  isCurrentlyOverdue,
  needsBatchFulfillmentReview,
  STUCK_CAUSES,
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

export const makeGetStuckBatches =
  ({ performance }: GetStuckBatchesDeps): GetStuckBatches =>
  async (input, actor) => {
    authorize(actor, 'dashboard.read');
    return performance.withStuckSnapshot(input, (snapshot) => dashboardOf(snapshot, input));
  };

async function dashboardOf(snapshot: StuckSnapshot, query: StuckQuery): Promise<StuckDashboard> {
  const { batches, today } = snapshot;
  const { kpis, causeCounts, byAge, total } = summarize(snapshot, query);
  const page = Math.min(query.page ?? 1, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const selected = selectPage(byAge, (page - 1) * PAGE_SIZE);
  return {
    asOf: today,
    kpis,
    distribution: stuckRows(stuckCountsByStage(batches, (batch) => batch.daysInStage)),
    causeCounts,
    total,
    page,
    pageSize: PAGE_SIZE,
    items: await pageItems(snapshot, selected),
  };
}

function summarize({ batches, today }: StuckSnapshot, query: StuckQuery) {
  const kpis = { openBatches: batches.length, overdue: 0, awaitingDate: 0, shippedNotReceived: 0 };
  const causeCounts: Record<StuckCause, number> = {
    missing_owner: 0, missing_factory: 0, supplier_pending: 0, missing_date: 0,
    exception_open: 0, aged_15: 0, bom_missing: 0, factory_demand_unlinked: 0,
  };
  const byAge = new Map<number, StuckCandidate[]>();
  let total = 0;
  for (const batch of batches) {
    const isOverdue = isCurrentlyOverdue(batch, today);
    kpis.overdue += Number(isOverdue);
    kpis.awaitingDate += Number(batch.status === 'awaiting_date');
    kpis.shippedNotReceived += Number(batch.inTransit);
    if (!matchesScope(query, { batch, isOverdue })) continue;

    const causes = causesOf(batch);
    for (const cause of STUCK_CAUSES) {
      if (causes[cause]) causeCounts[cause]++;
    }
    if (query.cause !== undefined && !causes[query.cause]) continue;

    total++;
    const group = byAge.get(batch.daysInStage);
    if (group === undefined) byAge.set(batch.daysInStage, [batch]);
    else group.push(batch);
  }
  return { kpis, causeCounts, byAge, total };
}

function matchesScope(query: StuckQuery, { batch, isOverdue }: { readonly batch: StuckCandidate; readonly isOverdue: boolean }) {
  if (query.card === 'overdue' && !isOverdue) return false;
  if (query.card === 'in_transit' && !batch.inTransit) return false;
  return (query.stage === undefined || batch.status === query.stage)
    && (query.bucket === undefined || stuckBucket(batch.daysInStage) === query.bucket);
}

function causesOf(batch: StuckCandidate): Record<StuckCause, boolean> {
  return {
    missing_owner: batch.buyerUserId === null,
    missing_factory: !batch.factoryLinked,
    supplier_pending: batch.supplierAliasPending,
    missing_date: batch.dateBuyerConfirmed === null,
    exception_open: batch.exceptionOpen,
    aged_15: stuckBucket(batch.daysInStage) === '15+',
    bom_missing: batch.bomMissing,
    factory_demand_unlinked: batch.factoryUnlinked,
  };
}

function selectPage(byAge: ReadonlyMap<number, StuckCandidate[]>, offset: number) {
  const selected: StuckCandidate[] = [];
  for (const [, group] of [...byAge].sort(([left], [right]) => right - left)) {
    if (offset >= group.length) {
      offset -= group.length;
      continue;
    }
    const end = offset + PAGE_SIZE - selected.length;
    selected.push(...group.sort(byBatchId).slice(offset, end));
    if (selected.length === PAGE_SIZE) break;
    offset = 0;
  }
  return selected;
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
