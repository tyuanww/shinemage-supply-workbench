import { and, desc, eq, isNotNull, notExists, sql } from 'drizzle-orm';
import { BATCH_STATUSES, LANES, LINE_STAGES, PO_FORMATS, businessDay, compareDates, countsInRecordedQuantity, isOpenBatch, localDate, overdueDays, type LocalDate } from '@sw/domain';
import type { PendingBatchSource, TodayCatalog, TodoBatchSource, TodoBatchView, TodoLineView } from '../../../../application/src/today/views.js';
import type { TodayCatalogScope, TodayFollowUps, TodayReadModel, UncommittedImport } from '../../../../application/src/ports/today-read-model.js';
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
    withSnapshot: (input, read) => readSnapshot(db, async (tx) => {
      const { scope } = input;
      const rows = await catalogScope(tx, scope);
      const catalog = await loadCatalog(tx, { today: input.today, scope, rows });
      return read({
        catalog,
        candidates: scope.includePending ? await loadPendingBatch(tx, { scope, rows }) : undefined,
        reviewCounts: scope.includeReview ? await loadReviewCounts(tx) : { aliases: 0, codes: 0, links: 0, multiName: 0 },
        uncommittedImports: scope.kind === 'personal' ? [] : await loadUncommittedImports({ db: tx, actorId: scope.actorId, timeZone }),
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

type ChildRows = Awaited<ReturnType<typeof deliveries>>;

type DeliveryEvidence =
  | ({ kind: 'shipment' } & Pick<typeof shipments.$inferSelect, 'batchId' | 'id' | 'qty' | 'fulfillment' | 'voidedAt' | 'shippedOn'>)
  | ({ kind: 'receipt' } & Pick<typeof receipts.$inferSelect, 'batchId' | 'qty' | 'fulfillment' | 'voidedAt' | 'receivedOn'>)
  | ({ kind: 'note' } & Pick<typeof deliveryNotes.$inferSelect, 'batchId' | 'status' | 'voidedAt'>);

type ReminderRow = { kind: 'reminder'; batchId: string; reminder: typeof followUps.$inferSelect['reminder'] };

function reminderRows(ids: readonly string[] | undefined) {
  if (ids?.length === 0) return sql``;
  const filter = ids === undefined ? sql`` : sql`and ${followUps.batchId} in (select unnest(${sql.param(ids)}::text[]))`;
  return sql`union all (
    select distinct on (${followUps.batchId}) 'reminder', ${followUps.batchId},
      null, null, null, null, null, null, null, ${followUps.reminder}
    from ${followUps}
    where ${followUps.batchId} is not null and ${followUps.reminder} is not null ${filter}
    order by ${followUps.batchId}, ${followUps.createdAt} desc, ${followUps.id} desc
  )`;
}

function addEvidence<Row extends DeliveryEvidence>(grouped: Map<string, Row[]>, row: Row) {
  const found = grouped.get(row.batchId);
  if (found === undefined) grouped.set(row.batchId, [row]);
  else found.push(row);
}

async function deliveries(db: AppDatabase, { batchIds, reminderIds }: {
  readonly batchIds: readonly string[] | undefined;
  readonly reminderIds: readonly string[] | undefined;
}) {
  const filter = batchIds === undefined ? sql`` : sql`where "batchId" = any ((select ${sql.param(batchIds)}::text[])::text[])`;
  const { rows } = await db.execute<DeliveryEvidence | ReminderRow>(sql`
    select evidence.*, null::jsonb as reminder from (
      select 'shipment' as kind, batch_id as "batchId", id, qty, fulfillment, voided_at as "voidedAt",
        shipped_on as "shippedOn", null::date as "receivedOn", null::text as status
      from ${shipments} where voided_at is null
      union all
      select 'receipt', batch_id, id, qty, fulfillment, voided_at, null, received_on, null
      from ${receipts} where voided_at is null
      union all
      select 'note', batch_id, id, null, null, voided_at, null, null, status
      from ${deliveryNotes} where voided_at is null
    ) evidence ${filter} ${reminderRows(reminderIds)}
  `);
  const shipped = new Map<string, Extract<DeliveryEvidence, { kind: 'shipment' }>[]>();
  const received = new Map<string, Extract<DeliveryEvidence, { kind: 'receipt' }>[]>();
  const notes = new Map<string, Extract<DeliveryEvidence, { kind: 'note' }>[]>();
  const reminders = new Map<string, string>();
  for (const row of rows) {
    switch (row.kind) {
      case 'shipment': addEvidence(shipped, row); break;
      case 'receipt': addEvidence(received, row); break;
      case 'note': addEvidence(notes, row); break;
      case 'reminder':
        if (row.reminder?.nextAt != null) reminders.set(row.batchId, row.reminder.nextAt);
        break;
    }
  }
  return { shipped, received, notes, reminders };
}

function batchFacts(head: CatalogRows['heads'][number], child: ChildRows) {
  const sent = child.shipped.get(head.id) ?? empty;
  const received = child.received.get(head.id) ?? empty;
  return {
    head,
    fulfillment: batchFulfillmentOf({ batch: head, sent, received }),
    noteStatus: batchNoteStatus(child.notes.get(head.id) ?? empty),
    shipments: recordedMovements(sent, (row, qty) => ({ qty, shippedOn: localDate(row.shippedOn) })),
    receipts: recordedMovements(received, (row, qty) => ({ qty, receivedOn: localDate(row.receivedOn) })),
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
    shippedQty: qtySum(input.shipments),
    receivedQty: qtySum(input.receipts),
    lastShippedOn: latestDay(input.shipments),
    fulfillment: input.fulfillment,
  };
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
  if (status !== 'received' && !isOpenBatch(status)) return null;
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
    shipments: batch.shipments,
    receipts: batch.receipts,
    earliestHintDate: earliest(dateFactoryRequired, dateSupplierPromised),
    ...(input.nextFollowUpAt === undefined ? {} : { nextFollowUpAt: input.nextFollowUpAt }),
    fulfillment: batch.fulfillment,
  };
}

const empty: readonly never[] = [];

function recordedMovements<Row extends Exclude<DeliveryEvidence, { kind: 'note' }>, View>(
  rows: readonly Row[], project: (row: Row, qty: number) => View,
): readonly View[] {
  if (rows.length === 0) return empty;
  const recorded: View[] = [];
  for (const row of rows) {
    if (!countsInRecordedQuantity(row)) continue;
    const qty = numberOrNull(row.qty);
    if (qty !== null) recorded.push(project(row, qty));
  }
  return recorded;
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

async function loadUncommittedImports({ db, actorId, timeZone }: { readonly db: AppDatabase; readonly actorId: string; readonly timeZone: string }): Promise<readonly UncommittedImport[]> {
  const rows = await db.select({ id: importBatches.id, createdAt: importBatches.createdAt }).from(importBatches)
    .where(and(eq(importBatches.createdBy, actorId), eq(importBatches.status, 'parsed')));
  return rows.map((row) => ({ id: row.id, createdBy: actorId, createdAt: `${businessDay(instant(row.createdAt), timeZone)}T12:00:00.000Z` }));
}
