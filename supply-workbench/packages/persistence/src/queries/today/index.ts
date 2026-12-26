import { and, desc, eq, isNotNull, notExists, sql } from 'drizzle-orm';
import { BATCH_STATUSES, LANES, LINE_STAGES, PO_FORMATS, businessDay, compareDates, localDate, overdueDays, tracksBatchFulfillment, type LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog, TodoBatchSource, TodoBatchView, TodoLineView } from '../../../../application/src/today/views.js';
import type { TodayCatalogScope, TodayFollowUps, TodayReadModel } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { numberOrNull } from '../../mappers/number.js';
import { reportedOrderStatus } from '../../mappers/reported-order-status.js';
import { instant } from '../../mappers/time.js';
import { parties, partyAliases, itemCodes, codeLinks } from '../../schema/platform.js';
import { deliveryBatches, followUps, orderLines, orderLineSnapshots, purchaseOrders } from '../../schema/orders.js';
import { batchNoteStatus } from '../batch-delivery.js';
import { readSnapshot } from '../read-snapshot.js';
import { byId, catalogScope, type CatalogRows } from './catalog-scope.js';
import { deliveries, deliveryFacts } from './deliveries.js';

export function todayQueries({ db, timeZone }: { readonly db: AppDatabase; readonly timeZone: string }): TodayReadModel {
  return {
    withSnapshot: (input, read) => readSnapshot(db, async (tx) => {
      const { scope } = input;
      const rows = await catalogScope(tx, scope);
      const catalog = await loadCatalog(tx, { today: input.today, scope, rows });
      return read({
        catalog,
        candidates: scope.includePending ? await loadPendingBatch(tx, { scope, rows }) : undefined,
        reviewCounts: scope.includeReview ? await loadReviewCounts(tx) : { aliases: 0, codes: 0, links: 0, multiName: 0 },
        uncommittedImports: rows.imports.map(({ id, createdAt }) => ({
          id, createdBy: scope.actorId, createdAt: `${businessDay(instant(createdAt), timeZone)}T12:00:00.000Z`,
        })),
        loadFollowUps: (batchIds) => latestFollowUps(tx, batchIds),
      });
    }),
  };
}

async function loadCatalog(db: AppDatabase, { today, scope, rows }: {
  readonly today: LocalDate;
  readonly scope: TodayCatalogScope;
  readonly rows: CatalogRows;
}): Promise<TodayCatalog> {
  const { lines, heads, orders, names, openExceptions } = rows;
  const lineOf = new Map(lines.map((row) => [row.id, row]));
  const reminderIds = scope.buyerScope === 'all' ? undefined : heads
    .filter((head) => lineOf.get(head.orderLineId)?.buyerUserId === scope.actorId).map(({ id }) => id);
  const orderOf = new Map(orders.map((row) => [row.id, row]));
  const batchIds = scope.kind === 'all' ? undefined : heads.map(({ id }) => id);
  const child = await deliveries(db, { batchIds, reminderIds });
  const sources: TodoBatchSource[] = [];
  const batches: TodoBatchView[] = [];
  for (const head of heads) {
    const batch = batchFacts(head, child);
    const view = batchView(batch);
    const source = batchSource(batch, { view, lineOf, orderOf, today, nextFollowUpAt: child.reminders.get(head.id) });
    if (source !== null) sources.push(source);
    if (view !== null) batches.push(view);
  }
  return {
    summarizedUnassigned: rows.summarizedUnassigned,
    exceptions: openExceptions,
    sources,
    lines: lines.flatMap((line) => lineView({ line, order: orderOf.get(line.purchaseOrderId) })),
    batches,
    parties: names,
  };
}

function unbatchedLineIds({ lines, heads }: CatalogRows, buyerId: string): string[] {
  const batched = new Set(heads.map(({ orderLineId }) => orderLineId));
  return lines.filter((line) => line.buyerUserId === buyerId && !batched.has(line.id)).map(({ id }) => id);
}

async function loadPendingBatch(db: AppDatabase, { scope, rows: catalog }: {
  readonly scope: TodayCatalogScope;
  readonly rows: CatalogRows;
}): Promise<readonly PendingBatchSource[]> {
  const unbatchedIds = scope.buyerScope === 'mine' ? unbatchedLineIds(catalog, scope.actorId) : undefined;
  if (unbatchedIds?.length === 0) return [];
  const hasBatch = db.select({ id: deliveryBatches.id }).from(deliveryBatches).where(eq(deliveryBatches.orderLineId, orderLines.id));
  const rows = await db.select({
    orderLineId: orderLines.id,
    poRaw: purchaseOrders.poRaw,
    nameRaw: orderLines.nameRaw,
    qtyOrdered: orderLines.qtyOrdered,
    unit: orderLines.unit,
    buyerUserId: orderLines.buyerUserId,
    receiverPartyId: parties.id,
    receiverIsOwnWarehouse: parties.isOwnWarehouse,
    cancelledAt: orderLines.cancelledAt,
    stage: orderLines.stage,
    reportedStatus: reportedOrderStatus,
  }).from(orderLines)
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .leftJoin(orderLineSnapshots, eq(orderLineSnapshots.id, orderLines.currentSnapshotId))
    .leftJoin(parties, eq(parties.id, orderLines.receiverPartyId))
    .where(unbatchedIds === undefined
      ? and(isNotNull(orderLines.buyerUserId), notExists(hasBatch))
      : byId(orderLines.id, unbatchedIds))
    .orderBy(purchaseOrders.poRaw, orderLines.nameRaw, orderLines.id);
  return rows.flatMap(({ buyerUserId, stage: stageRaw, qtyOrdered, receiverIsOwnWarehouse, ...row }) => {
    const stage = known(LINE_STAGES, stageRaw);
    const qty = numberOrNull(qtyOrdered);
    return buyerUserId === null || stage === null ? [] : [{
      ...row, buyerUserId, stage, qtyOrdered: Number.isFinite(qty) ? qty : null, receiverIsOwnWarehouse: receiverIsOwnWarehouse === true,
    }];
  });
}

async function latestFollowUps(db: AppDatabase, batchIds: readonly string[]): Promise<ReadonlyMap<string, TodayFollowUps>> {
  const history = new Map<string, TodayFollowUps>();
  if (batchIds.length === 0) return history;
  const isPromise = sql<boolean>`${followUps.kind} = 'promise'`;
  const rows = await db.selectDistinctOn([followUps.batchId, isPromise], {
    batchId: followUps.batchId, isPromise, id: followUps.id, text: followUps.text, createdAt: followUps.createdAt,
  }).from(followUps)
    .where(and(byId(followUps.batchId, batchIds), isNotNull(followUps.batchId)))
    .orderBy(followUps.batchId, isPromise, desc(followUps.createdAt), desc(followUps.id));
  for (const { batchId, isPromise, createdAt, ...row } of rows) {
    if (batchId === null) continue;
    const field = isPromise ? 'latestPromise' : 'latestFollowUp';
    history.set(batchId, { ...history.get(batchId), [field]: { ...row, createdAt: instant(createdAt) } });
  }
  return history;
}

function lineView(input: {
  readonly line: CatalogRows['lines'][number];
  readonly order: CatalogRows['orders'][number] | undefined;
}): TodoLineView[] {
  const lane = known(LANES, input.line.lane);
  if (lane === null) return [];
  const poFormat = input.order === undefined ? null : known(PO_FORMATS, input.order.poFormat);
  if (input.order !== undefined && poFormat === null) return [];
  return [{
    id: input.line.id,
    lane,
    poRaw: input.order === undefined ? null : input.order.poRaw,
    poFormat,
    nameRaw: input.line.nameRaw,
    itemCodeRaw: input.line.itemCodeRaw,
    barcodeRaw: input.line.barcodeRaw,
    buyerName: null,
  }];
}

function batchFacts(head: CatalogRows['heads'][number], child: Awaited<ReturnType<typeof deliveries>>) {
  return {
    head,
    ...deliveryFacts(head, child),
    noteStatus: batchNoteStatus(child.notes.get(head.id) ?? []),
  };
}

type BatchFacts = ReturnType<typeof batchFacts>;

function batchView(input: BatchFacts): TodoBatchView | null {
  const status = known(BATCH_STATUSES, input.head.status);
  if (status === null) return null;
  return {
    id: input.head.id,
    seq: input.head.seq,
    plannedQty: Number(input.head.plannedQty),
    status,
    noteStatus: input.noteStatus,
    dateBuyerConfirmed: dayOrNull(input.head.dateBuyerConfirmed),
    firstConfirmedDate: dayOrNull(input.head.firstConfirmedDate),
    dateFactoryRequired: dayOrNull(input.head.dateFactoryRequired),
    dateSupplierPromised: dayOrNull(input.head.dateSupplierPromised),
    shippedQty: input.shippedQty,
    receivedQty: input.receivedQty,
    lastShippedOn: input.lastShippedOn,
    fulfillment: input.fulfillment,
  };
}

function known<T extends string>(values: readonly T[], value: string): T | null {
  for (const item of values) if (item === value) return item;
  return null;
}

function batchSource(batch: BatchFacts, input: {
  readonly view: TodoBatchView | null;
  readonly lineOf: ReadonlyMap<string, CatalogRows['lines'][number]>;
  readonly orderOf: ReadonlyMap<string, CatalogRows['orders'][number]>;
  readonly today: LocalDate;
  readonly nextFollowUpAt: string | undefined;
}): TodoBatchSource | null {
  const line = input.lineOf.get(batch.head.orderLineId);
  if (line === undefined) return null;
  const { view } = input;
  if (view === null) throw new Error(`未知批次状态 ${batch.head.status}`);
  const { status, plannedQty, dateBuyerConfirmed, dateFactoryRequired, dateSupplierPromised } = view;
  if (!tracksBatchFulfillment(status)) return null;
  return {
    id: batch.head.id,
    orderLineId: batch.head.orderLineId,
    isLineCancelled: line.cancelledAt !== null,
    ownerUserId: line.buyerUserId,
    status,
    plannedQty,
    dateBuyerConfirmed,
    dateFactoryRequired,
    dateSupplierPromised,
    receiverPartyId: batch.head.receiverPartyId,
    supplierPartyId: input.orderOf.get(line.purchaseOrderId)?.supplierPartyId ?? null,
    overdueDays: overdueDays(view, input.today),
    noteStatus: batch.noteStatus,
    lastShippedOn: batch.lastShippedOn,
    lastReceivedOn: batch.lastReceivedOn,
    earliestHintDate: earliest(dateFactoryRequired, dateSupplierPromised),
    ...(input.nextFollowUpAt === undefined ? {} : { nextFollowUpAt: input.nextFollowUpAt }),
    fulfillment: batch.fulfillment,
  };
}

function earliest(left: LocalDate | null, right: LocalDate | null): LocalDate | null {
  if (left === null) return right;
  if (right === null) return left;
  return compareDates(left, right) <= 0 ? left : right;
}

function dayOrNull(value: string | null): LocalDate | null {
  return value === null ? null : localDate(value);
}

async function loadReviewCounts(db: AppDatabase) {
  const aliases = await db.$count(partyAliases, eq(partyAliases.status, 'pending'));
  const codes = await db.$count(itemCodes, eq(itemCodes.status, 'pending'));
  const links = await db.$count(codeLinks, eq(codeLinks.status, 'pending'));
  return { aliases, codes, links, multiName: 0 };
}
