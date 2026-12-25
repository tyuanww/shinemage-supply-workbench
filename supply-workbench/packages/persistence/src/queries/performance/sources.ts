import { and, between, eq, exists, inArray, isNotNull, isNull, not, sql } from 'drizzle-orm';
import { alias, unionAll } from 'drizzle-orm/pg-core';
import { BATCH_STATUSES, isOpenBatch, weeklyOnTimeWindow, type Lane, type LocalDate } from '@sw/domain';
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

type Source = 'records' | 'changes' | 'followUps' | 'parties' | 'users';
const sourcesByView: Record<PerformanceView, readonly Source[]> = {
  metrics: ['records', 'changes', 'followUps', 'parties', 'users'],
  stuck: ['records', 'parties', 'users'],
  buyers: ['followUps', 'users'],
  suppliers: ['records', 'changes', 'parties'],
};

const openBatchStatuses = BATCH_STATUSES.filter(isOpenBatch);

export async function loadSources(db: AppDatabase, scope: Scope) {
  const { view, lane } = scope;
  const isStuckView = view === 'stuck';
  const sources = sourcesByView[view];
  const [batchRows, lineRows, orderRows, records, changeRows, exceptionRows, followRows, partyRows, userRows, causes] = await Promise.all([
    db.select(batchColumns).from(deliveryBatches).innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
      .where(and(laneWhere(lane), isStuckView ? inArray(deliveryBatches.status, openBatchStatuses) : undefined)),
    db.select(lineColumns).from(orderLines),
    db.select(orderColumns).from(purchaseOrders),
    sources.includes('records') ? loadRecords(db, scope) : { receipts: [], shipments: [], notes: [] },
    sources.includes('changes') ? loadChanges(db, scope) : [],
    db.select({
      orderLineId: exceptions.orderLineId,
      batchId: exceptions.batchId,
      status: exceptions.status,
      createdAt: exceptions.createdAt,
      closedAt: exceptions.closedAt,
    }).from(exceptions).where(isStuckView ? eq(exceptions.status, 'open') : undefined),
    sources.includes('followUps') ? loadFollowUps(db, scope) : [],
    sources.includes('parties') ? db.select({ id: parties.id, displayName: parties.displayName }).from(parties) : [],
    sources.includes('users') ? db.select({ id: users.id, name: users.name }).from(users) : [],
    isStuckView ? loadCauses(db) : { factoryLinkRows: [], aliasRows: [], productRows: [], bomRows: [] },
  ]);
  return { batchRows, lineRows, orderRows, records, changeRows, exceptionRows, followRows, partyRows, userRows, ...causes };
}

function loadChanges(db: AppDatabase, scope: Scope) {
  const changeDay = sql`timezone(${sqlTimeZone(scope.timeZone)}, ${batchDateChanges.changedAt})::date`;
  return db.select({ batchId: batchDateChanges.batchId, changedAt: batchDateChanges.changedAt }).from(batchDateChanges)
    .where(and(
      eq(batchDateChanges.field, 'dateBuyerConfirmed'),
      isNotNull(batchDateChanges.oldValue),
      between(changeDay, scope.from, scope.to),
    ));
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

function sqlTimeZone(timeZone: string) {
  if (!/^[+-]/.test(timeZone)) return sql`${timeZone}::text`;
  // 固定偏移按 ISO 8601 解释正负号，PostgreSQL 的文本时区使用 POSIX 约定。
  const offset = new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone;
  return sql`${offset}::interval`;
}

function loadFollowUps(db: AppDatabase, scope: Scope) {
  if (scope.lane !== undefined) return [];
  const businessDay = sql`timezone(${sqlTimeZone(scope.timeZone)}, ${followUps.createdAt})::date`;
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
  const onTime = weeklyOnTimeWindow(scope.to);
  const receiptFrom = scope.from < onTime.from ? scope.from : onTime.from;
  const receiptScope = scope.view === 'stuck' ? open : and(
    eq(deliveryBatches.status, 'received'),
    between(deliveryBatches.firstConfirmedDate, receiptFrom, onTime.to),
  );
  const returnedNote = alias(deliveryNotes, 'returned_note');
  const returnedInPeriod = exists(db.select({ id: returnedNote.id }).from(returnedNote)
    .where(and(eq(returnedNote.batchId, deliveryBatches.id), isNull(returnedNote.voidedAt), between(returnedNote.returnedOn, scope.from, scope.to))));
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
  purchaseOrderId: orderLines.purchaseOrderId,
  nameRaw: orderLines.nameRaw,
  barcodeRaw: orderLines.barcodeRaw,
  buyerUserId: orderLines.buyerUserId,
  cancelledAt: orderLines.cancelledAt,
  stage: orderLines.stage,
} satisfies Record<keyof LineRow, unknown>;

const orderColumns = {
  id: purchaseOrders.id,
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
