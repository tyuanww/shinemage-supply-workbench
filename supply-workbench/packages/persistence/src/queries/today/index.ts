import { and, desc, eq, isNotNull, isNull, notExists, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { BATCH_STATUSES, LANES, LINE_STAGES, PO_FORMATS, businessDay, compareDates, countsInRecordedQuantity, isOpenBatch, localDate, overdueDays, type LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog, TodoBatchSource, TodoBatchView, TodoLineView } from '../../../../application/src/today/views.js';
import type { TodayCatalogScope, TodayReadModel, UncommittedImport } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { numberOrNull } from '../../mappers/number.js';
import { reportedOrderStatus } from '../../mappers/reported-order-status.js';
import { instant } from '../../mappers/time.js';
import { parties, partyAliases, itemCodes, codeLinks } from '../../schema/platform.js';
import { deliveryBatches, deliveryNotes, followUps, orderLines, orderLineSnapshots, purchaseOrders, receipts, shipments } from '../../schema/orders.js';
import { importBatches } from '../../schema/archive.js';
import { batchFulfillmentOf, batchNoteStatus } from '../batch-delivery.js';
import { readSnapshot } from '../read-snapshot.js';
import { byId, catalogScope, type CatalogRows } from './catalog-scope.js';

export function todayQueries({ db, timeZone }: { readonly db: AppDatabase; readonly timeZone: string }): TodayReadModel {
  return {
    load: (input) => readSnapshot(db, async (tx) => {
      const { scope, pendingBuyerId } = input;
      const rows = await catalogScope(tx, scope);
      const catalog = await loadCatalog(tx, { today: input.today, scope, rows });
      const unbatchedIds = pendingBuyerId === scope.actorId ? unbatchedLineIds(rows, pendingBuyerId) : undefined;
      return {
        catalog,
        candidates: pendingBuyerId === undefined ? undefined : await loadPendingBatch(tx, { buyerId: pendingBuyerId, unbatchedIds }),
        reviewCounts: input.includeReview ? await loadReviewCounts(tx) : { aliases: 0, codes: 0, links: 0, multiName: 0 },
        uncommittedImports: scope.kind === 'personal' ? [] : await loadUncommittedImports({ db: tx, actorId: scope.actorId, timeZone }),
      };
    }),
  };
}

async function loadCatalog(db: AppDatabase, { today, scope, rows }: {
  readonly today: LocalDate;
  readonly scope: TodayCatalogScope;
  readonly rows: CatalogRows;
}): Promise<TodayCatalog> {
  const { lines, heads, orders, names, openExceptions } = rows;
  const batchIds = scope.kind === 'all' ? undefined : sql.param(heads.map(({ id }) => id));
  const forBatch = (column: AnyPgColumn) => batchIds === undefined ? undefined : sql`${column} = any(${batchIds}::text[])`;
  const { messages, promises } = await latestFollowUps(db, forBatch(followUps.batchId));
  const reminders = await latestReminders(db, batchIds === undefined
    ? undefined
    : sql`${followUps.batchId} in (select unnest(${batchIds}::text[]))`);
  const lineOf = new Map(lines.map((row) => [row.id, row]));
  const orderOf = new Map(orders.map((row) => [row.id, row]));
  const child = await deliveries(db, forBatch);
  const viewRows = heads.map((head) => ({
    head,
    fulfillment: fulfillmentOf(head, child),
    latestFollowUp: messages.get(head.id),
    latestPromise: promises.get(head.id),
  }));
  return {
    exceptions: openExceptions,
    sources: viewRows.flatMap((batch) => batchSource({ ...batch, lineOf, orderOf, child, today, nextFollowUpAt: reminders.get(batch.head.id) })),
    lines: lines.flatMap((line) => lineView({ line, order: orderOf.get(line.purchaseOrderId) })),
    batches: viewRows.flatMap((batch) => batchView({ ...batch, child })),
    parties: names,
  };
}

function unbatchedLineIds({ lines, heads }: CatalogRows, buyerId: string): string[] {
  const batched = new Set(heads.map(({ orderLineId }) => orderLineId));
  return lines.filter((line) => line.buyerUserId === buyerId && !batched.has(line.id)).map(({ id }) => id);
}

async function loadPendingBatch(db: AppDatabase, { buyerId, unbatchedIds }: {
  readonly buyerId: string | null;
  readonly unbatchedIds: readonly string[] | undefined;
}): Promise<readonly PendingBatchSource[]> {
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
      ? and(isNotNull(orderLines.buyerUserId), buyerId === null ? undefined : eq(orderLines.buyerUserId, buyerId), notExists(hasBatch))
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

async function latestFollowUps(db: AppDatabase, batch: SQL | undefined) {
  const isPromise = sql<boolean>`${followUps.kind} = 'promise'`;
  const rows = await db.selectDistinctOn([followUps.batchId, isPromise], {
    batchId: followUps.batchId, isPromise, id: followUps.id, text: followUps.text, createdAt: followUps.createdAt,
  }).from(followUps)
    .where(and(batch, isNotNull(followUps.batchId)))
    .orderBy(followUps.batchId, isPromise, desc(followUps.createdAt), desc(followUps.id));
  const messages = new Map<string, NonNullable<TodoBatchView['latestFollowUp']>>();
  const promises = new Map<string, NonNullable<TodoBatchView['latestPromise']>>();
  for (const { batchId, isPromise, createdAt, ...row } of rows) {
    if (batchId === null) continue;
    (isPromise ? promises : messages).set(batchId, { ...row, createdAt: instant(createdAt) });
  }
  return { messages, promises };
}

async function latestReminders(db: AppDatabase, batch: SQL | undefined): Promise<ReadonlyMap<string, string>> {
  const rows = await db.selectDistinctOn([followUps.batchId], { batchId: followUps.batchId, reminder: followUps.reminder })
    .from(followUps)
    .where(and(batch, isNotNull(followUps.batchId), isNotNull(followUps.reminder)))
    .orderBy(followUps.batchId, desc(followUps.createdAt), desc(followUps.id));
  return new Map(rows.flatMap(({ batchId, reminder }) => batchId === null || reminder?.nextAt == null ? [] : [[batchId, reminder.nextAt]]));
}

function rowsByBatch<T extends { readonly batchId: string }>(rows: readonly T[]): ReadonlyMap<string, readonly T[]> {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const found = grouped.get(row.batchId);
    if (found === undefined) grouped.set(row.batchId, [row]);
    else found.push(row);
  }
  return grouped;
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

type ChildRows = Awaited<ReturnType<typeof deliveries>>;

async function deliveries(db: AppDatabase, forBatch: (column: AnyPgColumn) => SQL | undefined) {
  const sent = await db.select({
    batchId: shipments.batchId, id: shipments.id, qty: shipments.qty,
    fulfillment: shipments.fulfillment, voidedAt: shipments.voidedAt, shippedOn: shipments.shippedOn,
  }).from(shipments).where(and(isNull(shipments.voidedAt), forBatch(shipments.batchId)));
  const received = await db.select({
    batchId: receipts.batchId, qty: receipts.qty, fulfillment: receipts.fulfillment,
    voidedAt: receipts.voidedAt, receivedOn: receipts.receivedOn,
  }).from(receipts).where(and(isNull(receipts.voidedAt), forBatch(receipts.batchId)));
  const notes = await db.select({
    batchId: deliveryNotes.batchId, status: deliveryNotes.status, voidedAt: deliveryNotes.voidedAt,
  }).from(deliveryNotes).where(and(isNull(deliveryNotes.voidedAt), forBatch(deliveryNotes.batchId)));
  return { shipped: rowsByBatch(sent), received: rowsByBatch(received), notes: rowsByBatch(notes) };
}

function fulfillmentOf(head: CatalogRows['heads'][number], child: ChildRows) {
  return batchFulfillmentOf({ batch: head, sent: rowsOf(child.shipped, head.id), received: rowsOf(child.received, head.id) });
}

function batchView(input: {
  readonly head: CatalogRows['heads'][number];
  readonly child: ChildRows;
  readonly fulfillment: TodoBatchSource['fulfillment'];
  readonly latestFollowUp: TodoBatchView['latestFollowUp'];
  readonly latestPromise: TodoBatchView['latestPromise'];
}): TodoBatchView[] {
  const status = known(BATCH_STATUSES, input.head.status);
  if (status === null) return [];
  const shipped = activeShipments(rowsOf(input.child.shipped, input.head.id));
  const received = activeReceipts(rowsOf(input.child.received, input.head.id));
  return [{
    id: input.head.id,
    seq: input.head.seq,
    plannedQty: Number(input.head.plannedQty),
    status,
    noteStatus: batchNoteStatus(rowsOf(input.child.notes, input.head.id)),
    dateBuyerConfirmed: dayOrNull(input.head.dateBuyerConfirmed),
    firstConfirmedDate: dayOrNull(input.head.firstConfirmedDate),
    dateFactoryRequired: dayOrNull(input.head.dateFactoryRequired),
    dateSupplierPromised: dayOrNull(input.head.dateSupplierPromised),
    shippedQty: qtySum(shipped),
    receivedQty: qtySum(received),
    lastShippedOn: latestDay(shipped),
    fulfillment: input.fulfillment,
    ...(input.latestFollowUp === undefined ? {} : { latestFollowUp: input.latestFollowUp }),
    ...(input.latestPromise === undefined ? {} : { latestPromise: input.latestPromise }),
  }];
}

function known<T extends string>(values: readonly T[], value: string): T | null {
  for (const item of values) if (item === value) return item;
  return null;
}

function qtySum(rows: readonly { readonly qty: number }[]): number {
  return rows.reduce((sum, row) => sum + row.qty, 0);
}

function latestDay(rows: readonly { readonly shippedOn: LocalDate }[]): LocalDate | null {
  return rows.reduce<LocalDate | null>((latest, row) => {
    if (latest === null || compareDates(row.shippedOn, latest) > 0) return row.shippedOn;
    return latest;
  }, null);
}

function batchSource(input: {
  readonly head: CatalogRows['heads'][number];
  readonly lineOf: ReadonlyMap<string, CatalogRows['lines'][number]>;
  readonly orderOf: ReadonlyMap<string, CatalogRows['orders'][number]>;
  readonly child: ChildRows;
  readonly today: LocalDate;
  readonly fulfillment: TodoBatchSource['fulfillment'];
  readonly nextFollowUpAt: string | undefined;
}): TodoBatchSource[] {
  const line = input.lineOf.get(input.head.orderLineId);
  if (line === undefined) return [];
  const note = batchNoteStatus(rowsOf(input.child.notes, input.head.id));
  if (!listed(input.head.status)) return [];
  const confirmed = dayOrNull(input.head.dateBuyerConfirmed);
  const factory = dayOrNull(input.head.dateFactoryRequired);
  const promised = dayOrNull(input.head.dateSupplierPromised);
  return [{
    id: input.head.id,
    orderLineId: input.head.orderLineId,
    isLineCancelled: line.cancelledAt !== null,
    ownerUserId: line.buyerUserId,
    status: oneStatus(input.head.status),
    plannedQty: Number(input.head.plannedQty),
    dateBuyerConfirmed: confirmed,
    dateFactoryRequired: factory,
    dateSupplierPromised: promised,
    receiverPartyId: input.head.receiverPartyId,
    supplierPartyId: input.orderOf.get(line.purchaseOrderId)?.supplierPartyId ?? null,
    overdueDays: overdueDays({ status: oneStatus(input.head.status), dateBuyerConfirmed: confirmed }, input.today),
    noteStatus: note,
    shipments: activeShipments(rowsOf(input.child.shipped, input.head.id)),
    receipts: activeReceipts(rowsOf(input.child.received, input.head.id)),
    earliestHintDate: earliest(factory, promised),
    ...(input.nextFollowUpAt === undefined ? {} : { nextFollowUpAt: input.nextFollowUpAt }),
    fulfillment: input.fulfillment,
  }];
}

function listed(status: string): boolean {
  return status === 'received' || isOpenBatch(oneStatus(status));
}

function rowsOf<T>(grouped: ReadonlyMap<string, readonly T[]>, batchId: string): readonly T[] {
  return grouped.get(batchId) ?? [];
}

function activeShipments(rows: readonly Pick<typeof shipments.$inferSelect, 'qty' | 'fulfillment' | 'voidedAt' | 'shippedOn'>[]) {
  return rows.flatMap((row) => {
    if (!countsInRecordedQuantity(row)) return [];
    const qty = numberOrNull(row.qty);
    if (qty === null) return [];
    return [{ qty, shippedOn: localDate(row.shippedOn) }];
  });
}

function activeReceipts(rows: readonly Pick<typeof receipts.$inferSelect, 'qty' | 'fulfillment' | 'voidedAt' | 'receivedOn'>[]) {
  return rows.flatMap((row) => {
    if (!countsInRecordedQuantity(row)) return [];
    const qty = numberOrNull(row.qty);
    if (qty === null) return [];
    return [{ qty, receivedOn: localDate(row.receivedOn) }];
  });
}

function earliest(left: LocalDate | null, right: LocalDate | null): LocalDate | null {
  if (left === null) return right;
  if (right === null) return left;
  return compareDates(left, right) <= 0 ? left : right;
}

function dayOrNull(value: string | null): LocalDate | null {
  return value === null ? null : localDate(value);
}

function oneStatus(value: string): TodoBatchSource['status'] {
  if (value === 'awaiting_date' || value === 'confirmed' || value === 'shipped' || value === 'partially_received' || value === 'received' || value === 'closed' || value === 'cancelled') return value;
  throw new Error(`未知批次状态 ${value}`);
}

async function loadReviewCounts(db: AppDatabase) {
  const aliases = await db.$count(partyAliases, eq(partyAliases.status, 'pending'));
  const codes = await db.$count(itemCodes, eq(itemCodes.status, 'pending'));
  const links = await db.$count(codeLinks, eq(codeLinks.status, 'pending'));
  return { aliases, codes, links, multiName: 0 };
}

async function loadUncommittedImports({ db, actorId, timeZone }: { readonly db: AppDatabase; readonly actorId: string; readonly timeZone: string }): Promise<readonly UncommittedImport[]> {
  const rows = await db.select({ id: importBatches.id, createdAt: importBatches.createdAt }).from(importBatches)
    .where(and(eq(importBatches.createdBy, actorId), eq(importBatches.status, 'parsed')));
  return rows.map((row) => ({ id: row.id, createdBy: actorId, createdAt: `${businessDay(instant(row.createdAt), timeZone)}T12:00:00.000Z` }));
}
