import { and, desc, eq, isNotNull, notExists, sql } from 'drizzle-orm';
import { BATCH_STATUSES, LANES, LINE_STAGES, PO_FORMATS, businessDay, compareDates, localDate, overdueDays, tracksBatchFulfillment, type LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog, TodoBatchFacts, TodoBatchSource, TodoBatchView, TodoLineView } from '../../../../application/src/today/views.js';
import type { TodayBadgeScope, TodayCatalogScope, TodayFollowUps, TodayReadModel } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { numberOrNull } from '../../mappers/number.js';
import { reportedOrderStatus } from '../../mappers/reported-order-status.js';
import { instant } from '../../mappers/time.js';
import { parties, partyAliases, itemCodes, codeLinks } from '../../schema/platform.js';
import { deliveryBatches, followUps, orderLines, orderLineSnapshots, purchaseOrders } from '../../schema/orders.js';
import { batchNoteStatus } from '../batch-delivery.js';
import { readSnapshot } from '../read-snapshot.js';
import { badgeBatchRows, badgeExceptions, byId, catalogScope, importsAndUnassigned, sampledBadgeBatchRows, type BatchProjectionHead, type CatalogRows, type ImportRow } from './catalog-scope.js';
import { deliveries, deliveryFacts } from './deliveries.js';

export function todayQueries({ db, timeZone }: { readonly db: AppDatabase; readonly timeZone: string }): TodayReadModel {
  return {
    loadBadgeInput: ({ scope, today, knownUnassignedItemLimit }) => readSnapshot(db, async (tx) => {
      const { imports, unassigned } = await importsAndUnassigned(tx, { actorId: scope.actorId, shouldProbe: scope.kind === 'mine' });
      const rows = unassigned?.dense
        ? await sampledBadgeBatchRows(tx, { actorId: scope.actorId, unassigned, limit: knownUnassignedItemLimit })
        : await badgeBatchRows(tx, scope);
      return {
        batches: await loadBadgeBatches(tx, { scope, today, rows }),
        exceptions: await badgeExceptions(tx, scope),
        reviewCounts: await loadReviewCounts(tx, scope.includeReview),
        uncommittedImports: importSources(imports, { actorId: scope.actorId, timeZone }),
      };
    }),
    withSnapshot: (input, read) => readSnapshot(db, async (tx) => {
      const { scope } = input;
      const rows = await catalogScope(tx, scope);
      const catalog = await loadCatalog(tx, { today: input.today, scope, rows });
      return read({
        catalog,
        candidates: scope.includePending ? await loadPendingBatch(tx, { scope, rows }) : undefined,
        reviewCounts: await loadReviewCounts(tx, scope.includeReview),
        uncommittedImports: importSources(rows.imports, { actorId: scope.actorId, timeZone }),
        loadFollowUps: (batchIds) => latestFollowUps(tx, batchIds),
      });
    }),
  };
}

async function loadBadgeBatches(db: AppDatabase, { today, scope, rows }: {
  readonly today: LocalDate;
  readonly scope: TodayBadgeScope;
  readonly rows: Awaited<ReturnType<typeof badgeBatchRows>>;
}): Promise<TodoBatchFacts[]> {
  if (rows.length === 0) return [];
  const isAll = scope.kind === 'all';
  const batchIds = isAll ? undefined : rows.map(({ head }) => head.id);
  const reminderIds = isAll ? undefined : rows.filter((row) => row.ownerUserId === scope.actorId).map(({ head }) => head.id);
  const child = await deliveries(db, { batchIds, reminderIds });
  return rows.flatMap(({ head, ...line }) => {
    const source = batchSource(batchFacts(head, child), { ...line, today, nextFollowUpAt: child.reminders.get(head.id) });
    return source === null ? [] : [source];
  });
}

function importSources(rows: readonly ImportRow[], { actorId, timeZone }: { readonly actorId: string; readonly timeZone: string }) {
  return rows.map(({ id, createdAt }) => ({
    id, createdBy: actorId, createdAt: `${businessDay(instant(createdAt), timeZone)}T12:00:00.000Z`,
  }));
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
    const line = lineOf.get(head.orderLineId);
    if (line !== undefined) {
      const facts = batchSource(batch, {
        isLineCancelled: line.cancelledAt !== null, ownerUserId: line.buyerUserId,
        today, nextFollowUpAt: child.reminders.get(head.id),
      });
      if (facts !== null) sources.push({
        ...facts, receiverPartyId: head.receiverPartyId, supplierPartyId: orderOf.get(line.purchaseOrderId)?.supplierPartyId ?? null,
      });
    }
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

function batchFacts<Head extends BatchProjectionHead>(head: Head, child: Awaited<ReturnType<typeof deliveries>>) {
  const status = known(BATCH_STATUSES, head.status);
  return {
    head,
    ...deliveryFacts(head, child),
    noteStatus: batchNoteStatus(child.notes.get(head.id) ?? []),
    summary: status === null ? null : {
      status,
      plannedQty: Number(head.plannedQty),
      dateBuyerConfirmed: dayOrNull(head.dateBuyerConfirmed),
      dateFactoryRequired: dayOrNull(head.dateFactoryRequired),
      dateSupplierPromised: dayOrNull(head.dateSupplierPromised),
    },
  };
}

function batchView(input: ReturnType<typeof batchFacts<CatalogRows['heads'][number]>>): TodoBatchView | null {
  if (input.summary === null) return null;
  return {
    ...input.summary,
    id: input.head.id,
    seq: input.head.seq,
    noteStatus: input.noteStatus,
    firstConfirmedDate: dayOrNull(input.head.firstConfirmedDate),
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

function batchSource(batch: ReturnType<typeof batchFacts>, input: {
  readonly isLineCancelled: boolean;
  readonly ownerUserId: string | null;
  readonly today: LocalDate;
  readonly nextFollowUpAt: string | undefined;
}): TodoBatchFacts | null {
  const { summary } = batch;
  if (summary === null) throw new Error(`未知批次状态 ${batch.head.status}`);
  const { status, dateFactoryRequired, dateSupplierPromised } = summary;
  if (!tracksBatchFulfillment(status)) return null;
  return {
    ...summary,
    id: batch.head.id,
    orderLineId: batch.head.orderLineId,
    isLineCancelled: input.isLineCancelled,
    ownerUserId: input.ownerUserId,
    overdueDays: overdueDays(summary, input.today),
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

async function loadReviewCounts(db: AppDatabase, shouldInclude: boolean) {
  if (!shouldInclude) return { aliases: 0, codes: 0, links: 0, multiName: 0 };
  const aliases = await db.$count(partyAliases, eq(partyAliases.status, 'pending'));
  const codes = await db.$count(itemCodes, eq(itemCodes.status, 'pending'));
  const links = await db.$count(codeLinks, eq(codeLinks.status, 'pending'));
  return { aliases, codes, links, multiName: 0 };
}
