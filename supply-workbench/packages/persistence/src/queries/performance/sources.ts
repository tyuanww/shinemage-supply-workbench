import { and, between, eq, inArray, isNotNull, isNull, ne, not, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { alias, unionAll } from 'drizzle-orm/pg-core';
import { BATCH_STATUSES, LANES, LINE_STAGES, isInFollowStage, isOpenBatch, weeklyOnTimeWindow, type Lane, type LocalDate } from '@sw/domain';
import type { PerformanceView } from '../../../../application/src/ports/performance-read-model.js';
import type { AppDatabase } from '../../client.js';
import { batchDateChanges, deliveryBatches, deliveryNotes, exceptions, followUps, orderLines, purchaseOrders, receipts, shipments } from '../../schema/orders.js';
import { partyAliases, parties, users } from '../../schema/platform.js';
import { bomLines, products } from '../../schema/archive.js';
import { effectiveFactoryLinks } from '../factory-links/line-association.js';
import { activeFactoryBatchIds } from '../factory-links/snapshot-scope.js';
import type { BatchRow, LineRow, NoteRow, OrderRow, ReceiptRow, ShipmentRow } from './batch.js';

type Scope = {
  readonly lane: Lane | undefined;
  readonly timeZone: string;
  readonly from: LocalDate;
  readonly to: LocalDate;
  readonly view: PerformanceView;
};

const openBatchStatuses = BATCH_STATUSES.filter(isOpenBatch);
const followLineStages = LINE_STAGES.filter(isInFollowStage);
const exceptionBatchLine = alias(orderLines, 'exception_batch_line');
const exceptionBatchOrder = alias(purchaseOrders, 'exception_batch_order');

export async function loadSources(db: AppDatabase, scope: Scope) {
  const { view } = scope;
  const isStuckView = view === 'stuck';
  const hasSupplierMetrics = view === 'suppliers' || view === 'metrics';
  const hasBuyerLoad = view === 'buyers' || view === 'metrics';
  const [batchRows, buyerSources, supplierRows, records, changeRows, exceptionRows, partyRows, userRows, causes] = await Promise.all([
    loadBatches(db, scope),
    hasBuyerLoad ? loadBuyerSources(db, scope) : { lineRows: [], buyerRows: [], followRows: [] },
    hasSupplierMetrics ? loadSupplierIds(db, scope) : [],
    view === 'buyers' ? { receipts: [], shipments: [], notes: [] } : loadRecords(db, scope),
    hasSupplierMetrics ? loadChanges(db, scope) : [],
    loadExceptions(db, scope),
    view === 'buyers' ? [] : db.select({ id: parties.id, displayName: parties.displayName }).from(parties),
    view === 'suppliers' ? [] : db.select({ id: users.id, name: users.name }).from(users),
    isStuckView ? loadCauses(db) : { factoryLinkRows: [], aliasRows: [], productRows: [], bomRows: [] },
  ]);
  return { batchRows, supplierRows, records, changeRows, exceptionRows, partyRows, userRows, ...buyerSources, ...causes };
}

function loadBatches(db: AppDatabase, scope: Scope) {
  const open = inArray(deliveryBatches.status, openBatchStatuses);
  const isOpenOnly = scope.view === 'stuck' || scope.view === 'buyers';
  return db.select({ row: batchColumns, line: lineColumns, order: orderColumns }).from(deliveryBatches)
    .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .where(and(laneWhere(scope.lane), isOpenOnly ? open : or(
      open,
      and(ne(deliveryBatches.status, 'cancelled'), dueInWindow(scope)),
      noteReturnedInPeriod(db, scope),
    )));
}

function loadSupplierIds(db: AppDatabase, scope: Scope) {
  return db.selectDistinct({ id: purchaseOrders.supplierPartyId }).from(deliveryBatches)
    .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .where(and(laneWhere(scope.lane), isNotNull(purchaseOrders.supplierPartyId)));
}

async function loadBuyerSources(db: AppDatabase, scope: Scope) {
  const lane = laneWhere(scope.lane) ?? inArray(orderLines.lane, LANES);
  const [lineRows, buyerRows, followRows] = await Promise.all([
    db.select({ id: orderLines.id, lane: orderLines.lane, stage: orderLines.stage, buyerUserId: orderLines.buyerUserId })
      .from(orderLines).where(and(lane, inArray(orderLines.stage, followLineStages))),
    loadBuyerIds(db, lane),
    loadFollowUps(db, scope),
  ]);
  return { lineRows, buyerRows, followRows };
}

function loadBuyerIds(db: AppDatabase, lane: SQL) {
  const closedExceptionLines = db.select({ id: exceptions.orderLineId }).from(exceptions).where(eq(exceptions.status, 'closed'));
  return db.selectDistinct({ id: orderLines.buyerUserId }).from(orderLines).where(and(
    isNotNull(orderLines.buyerUserId),
    or(and(lane, inArray(orderLines.stage, LINE_STAGES)), inArray(orderLines.id, closedExceptionLines)),
  ));
}

function loadChanges(db: AppDatabase, scope: Scope) {
  const changeDay = businessDate(batchDateChanges.changedAt, scope.timeZone);
  return db.select({
    changedAt: batchDateChanges.changedAt,
    lane: orderLines.lane,
    orderId: purchaseOrders.id,
    supplierPartyId: purchaseOrders.supplierPartyId,
  }).from(batchDateChanges)
    .leftJoin(deliveryBatches, eq(deliveryBatches.id, batchDateChanges.batchId))
    .leftJoin(orderLines, and(eq(orderLines.id, deliveryBatches.orderLineId), laneWhere(scope.lane)))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .where(and(
      eq(batchDateChanges.field, 'dateBuyerConfirmed'),
      isNotNull(batchDateChanges.oldValue),
      between(changeDay, scope.from, scope.to),
    ));
}

function loadExceptions(db: AppDatabase, scope: Scope) {
  return db.select({
    orderLineId: exceptions.orderLineId,
    status: exceptions.status,
    createdAt: exceptions.createdAt,
    closedAt: exceptions.closedAt,
    lane: orderLines.lane,
    supplierPartyId: purchaseOrders.supplierPartyId,
    lineBuyerUserId: orderLines.buyerUserId,
    batchBuyerUserId: exceptionBatchLine.buyerUserId,
    batchOrderId: exceptionBatchOrder.id,
  }).from(exceptions)
    .leftJoin(orderLines, eq(orderLines.id, exceptions.orderLineId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .leftJoin(deliveryBatches, and(eq(deliveryBatches.id, exceptions.batchId),
      scope.view === 'stuck' ? inArray(deliveryBatches.status, openBatchStatuses) : undefined))
    .leftJoin(exceptionBatchLine, and(eq(exceptionBatchLine.id, deliveryBatches.orderLineId),
      scope.lane === undefined ? undefined : eq(exceptionBatchLine.lane, scope.lane)))
    .leftJoin(exceptionBatchOrder, eq(exceptionBatchOrder.id, exceptionBatchLine.purchaseOrderId))
    .where(exceptionScope(scope));
}

function exceptionScope(scope: Scope) {
  if (scope.view === 'stuck') return eq(exceptions.status, 'open');
  const open = ne(exceptions.status, 'closed');
  if (scope.view !== 'metrics') return open;
  return or(
    open,
    between(businessDate(exceptions.createdAt, scope.timeZone), scope.from, scope.to),
    between(businessDate(exceptions.closedAt, scope.timeZone), scope.from, scope.to),
  );
}

async function loadCauses(db: AppDatabase) {
  const [factoryLinkRows, aliasRows, productRows, bomRows] = await Promise.all([
    activeFactoryBatchIds(db).then((ids) => effectiveFactoryLinks({ db, activeFactoryBatchIds: ids })),
    db.selectDistinct({ normName: partyAliases.normName }).from(partyAliases).where(eq(partyAliases.status, 'pending')),
    db.selectDistinct({ barcodeRaw: products.barcodeRaw }).from(products),
    db.selectDistinct({ productBarcodeRaw: bomLines.productBarcodeRaw }).from(bomLines),
  ]);
  return { factoryLinkRows, aliasRows, productRows, bomRows };
}

function businessDate(column: SQLWrapper, timeZone: string) {
  return sql`timezone(${sqlTimeZone(timeZone)}, ${column})::date`;
}

function sqlTimeZone(timeZone: string) {
  if (!/^[+-]/.test(timeZone)) return sql`${timeZone}::text`;
  // 固定偏移按 ISO 8601 解释正负号，PostgreSQL 的文本时区使用 POSIX 约定。
  const offset = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  return sql`${offset}::interval`;
}

function loadFollowUps(db: AppDatabase, scope: Scope) {
  if (scope.lane !== undefined) return [];
  const businessDay = businessDate(followUps.createdAt, scope.timeZone);
  const inPeriod = between(businessDay, scope.from, scope.to);
  const current = db.select({ createdBy: followUps.createdBy, on: sql<string>`(${businessDay})::text`.as('on') })
    .from(followUps).where(inPeriod);
  // 历史跟进仍决定采购员是否出现在负荷列表，每个采购员保留一条期间外事实即可。
  const historical = db.select({ createdBy: followUps.createdBy, on: sql<string>`min(${businessDay})::text`.as('on') })
    .from(followUps).where(not(inPeriod)).groupBy(followUps.createdBy);
  return unionAll(current, historical);
}

async function loadRecords(db: AppDatabase, scope: Scope) {
  const lane = laneWhere(scope.lane);
  const open = inArray(deliveryBatches.status, openBatchStatuses);
  const receiptScope = scope.view === 'stuck' ? open : and(
    eq(deliveryBatches.status, 'received'),
    dueInWindow(scope),
  );
  const returnedInPeriod = noteReturnedInPeriod(db, scope);
  const [receiptRows, shipmentRows, noteRows] = await Promise.all([
    db.select(receiptColumns).from(receipts)
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, receipts.batchId))
      .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
      .where(and(lane, isNull(receipts.voidedAt), receiptScope)),
    db.select(shipmentColumns).from(shipments)
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, shipments.batchId))
      .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
      .where(and(lane, isNull(shipments.voidedAt), scope.view === 'stuck' ? open : returnedInPeriod)),
    db.select(noteColumns).from(deliveryNotes)
      .innerJoin(deliveryBatches, eq(deliveryBatches.id, deliveryNotes.batchId))
      .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
      .where(and(lane, isNull(deliveryNotes.voidedAt), scope.view === 'stuck' ? open : and(isNotNull(deliveryNotes.returnedOn), returnedInPeriod))),
  ]);
  return { receipts: receiptRows, shipments: shipmentRows, notes: noteRows };
}

function dueInWindow(scope: Scope) {
  const onTime = weeklyOnTimeWindow(scope.to);
  const from = scope.from < onTime.from ? scope.from : onTime.from;
  return between(deliveryBatches.firstConfirmedDate, from, onTime.to);
}

function noteReturnedInPeriod(db: AppDatabase, scope: Scope) {
  return inArray(deliveryBatches.id, db.select({ id: deliveryNotes.batchId }).from(deliveryNotes).where(and(
    isNull(deliveryNotes.voidedAt),
    between(deliveryNotes.returnedOn, scope.from, scope.to),
  )));
}

function laneWhere(lane: Lane | undefined) {
  return lane === undefined ? undefined : eq(orderLines.lane, lane);
}

const batchColumns = {
  id: deliveryBatches.id,
  orderLineId: deliveryBatches.orderLineId,
  seq: deliveryBatches.seq,
  plannedQty: deliveryBatches.plannedQty,
  plannedUnit: deliveryBatches.plannedUnit,
  receiverPartyId: deliveryBatches.receiverPartyId,
  firstConfirmedDate: deliveryBatches.firstConfirmedDate,
  dateBuyerConfirmed: deliveryBatches.dateBuyerConfirmed,
  status: deliveryBatches.status,
  statusChangedAt: deliveryBatches.statusChangedAt,
  cancelledAt: deliveryBatches.cancelledAt,
  closedAt: deliveryBatches.closedAt,
} satisfies Record<keyof BatchRow, unknown>;

const lineColumns = {
  id: orderLines.id,
  lane: orderLines.lane,
  nameRaw: orderLines.nameRaw,
  barcodeRaw: orderLines.barcodeRaw,
  buyerUserId: orderLines.buyerUserId,
  cancelledAt: orderLines.cancelledAt,
} satisfies Record<keyof LineRow, unknown>;

const orderColumns = {
  poRaw: purchaseOrders.poRaw,
  supplierPartyId: purchaseOrders.supplierPartyId,
  supplierRaw: purchaseOrders.supplierRaw,
} satisfies Record<keyof OrderRow, unknown>;

const receiptColumns = {
  batchId: receipts.batchId,
  receivedOn: receipts.receivedOn,
  voidedAt: receipts.voidedAt,
  qty: receipts.qty,
  fulfillment: receipts.fulfillment,
} satisfies Record<keyof ReceiptRow, unknown>;

const shipmentColumns = {
  id: shipments.id,
  batchId: shipments.batchId,
  shippedOn: shipments.shippedOn,
  voidedAt: shipments.voidedAt,
  qty: shipments.qty,
  fulfillment: shipments.fulfillment,
} satisfies Record<keyof ShipmentRow, unknown>;

const noteColumns = {
  batchId: deliveryNotes.batchId,
  returnedOn: deliveryNotes.returnedOn,
  voidedAt: deliveryNotes.voidedAt,
  status: deliveryNotes.status,
} satisfies Record<keyof NoteRow, unknown>;
