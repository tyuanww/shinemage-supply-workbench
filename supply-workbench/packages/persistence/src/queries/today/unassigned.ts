import { BATCH_STATUSES, NOTE_STATUSES, isBatchNoteMissing, isOpenBatch, tracksBatchFulfillment } from '@sw/domain';
import { and, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, deliveryNotes, exceptions, orderLines, receipts, shipments } from '../../schema/orders.js';

function validBusinessDate(date: AnyPgColumn) {
  return sql`${date} between date '0001-01-01' and date '9999-12-31'`;
}

function positiveEvidence(value: SQL) {
  return sql`jsonb_typeof(${value}) = 'string' and (
    (${value} #>> '{}') collate "C" ~ '[A-Za-z0-9]' or
    case when getdatabaseencoding() = 'UTF8' then (${value} #>> '{}') collate "C" ~ '[一-龥]' else false end
  )`;
}

type Movements = typeof shipments | typeof receipts;

function unassignedLines(db: AppDatabase, actorId: string) {
  const buyer = orderLines.buyerUserId;
  const hasMovements = sql`(select min(${shipments.id}) from ${shipments}) is not null
    or (select min(${receipts.id}) from ${receipts}) is not null`;
  const hasForeignOrders = sql`(select max(${buyer}) from ${orderLines}) > ${actorId}
    or (select min(${buyer}) from ${orderLines}) < ${actorId}`;
  return db.$with('unassigned_ids').as(db.select({ id: orderLines.id }).from(orderLines)
    .where(and(isNull(buyer), sql`case when ${hasMovements} then ${hasForeignOrders} end`)));
}

type ScopedLines = ReturnType<typeof unassignedLines>;

const movementPriority = { verified: sql`0`, legacy: sql`1`, detail: sql`2` };

const trackedStatuses = BATCH_STATUSES.filter(tracksBatchFulfillment);
const noteRequired = trackedStatuses.filter((status) => isBatchNoteMissing({ status, noteStatus: 'missing' }));
const returnedNotes = NOTE_STATUSES.filter((status) => status !== 'missing');

function movementSummary(db: AppDatabase, { records, lines }: { readonly records: Movements; readonly lines: ScopedLines }) {
  const isShipment = records === shipments;
  const date = isShipment ? shipments.shippedOn : receipts.receivedOn;
  const prefix = isShipment ? 'sent' : 'received';
  const kind = isShipment ? 'verified' : 'received';
  const independent = isShipment
    ? sql`not (${records.fulfillment} ? 'reportId')`
    : sql`${receipts.category} = 'normal' and ${records.fulfillment}->>'disposition' = 'normal'
      and not (${records.fulfillment} ? 'arrival')`;
  const batch = deliveryBatches;
  const verified = sql`${records.fulfillment}->>'kind' = ${kind}
    and ${records.fulfillment}->'reviewReason' = 'null'::jsonb
    and ${positiveEvidence(sql`${records.fulfillment}->'evidence'`)}
    and ${positiveEvidence(sql`${records.fulfillment}->'unit'`)}
    and ${independent} and ${records.fulfillment}->>'unit' = ${batch.plannedUnit}`;
  const legacy = sql`${records.fulfillment} is null`;
  const positiveWholeOrFullQty = sql`${records.qty} > 0 and (${records.qty} = trunc(${records.qty}) or ${records.qty} = ${batch.plannedQty})`;
  const fields = {
    batchId: records.batchId,
    state: sql`case
      when not (${validBusinessDate(date)}) then ${movementPriority.detail}
      when ${legacy} then ${movementPriority.legacy}
      when ${verified} and ${positiveWholeOrFullQty} then ${movementPriority.verified}
      else ${movementPriority.detail} end`.as('state'),
    qty: sql`${records.qty}::double precision`.as('qty'),
  };
  const hasLineFilter = sql`exists(select 1 from ${lines})`;
  const movements = () => db.select(fields).from(records).innerJoin(batch, eq(records.batchId, batch.id));
  const rows = movements().where(and(isNull(records.voidedAt), sql`not ${hasLineFilter}`))
    .unionAll(movements().innerJoin(lines, eq(batch.orderLineId, lines.id))
      .where(and(isNull(records.voidedAt), hasLineFilter)));

  return db.select({
    batchId: sql<string>`batch_id`.as(prefix + '_batch_id'),
    needsDetail: sql<boolean>`max(state) = ${movementPriority.detail}`.as(prefix + '_detail'),
    legacy: sql<boolean>`max(state) = ${movementPriority.legacy}`.as(prefix + '_legacy'),
    qty: sql<number>`sum(qty)`.as(prefix + '_qty'),
  }).from(sql`(${rows} offset 0) as movements`).groupBy(sql`batch_id`).as(prefix + '_summary');
}

function batchNotes(db: AppDatabase) {
  const batch = deliveryBatches;
  return db.select({
    batchId: deliveryNotes.batchId,
    complete: sql<boolean>`count(*) = 1 and bool_and(${inArray(deliveryNotes.status, returnedNotes)})`.as('complete'),
  }).from(deliveryNotes)
    .innerJoin(batch, eq(deliveryNotes.batchId, batch.id))
    .innerJoin(orderLines, eq(batch.orderLineId, orderLines.id))
    .where(and(isNull(orderLines.buyerUserId), isNull(deliveryNotes.voidedAt), inArray(batch.status, noteRequired)))
    .groupBy(deliveryNotes.batchId).as('notes');
}

function unassignedBatches(db: AppDatabase, { actorId, lines }: { readonly actorId: string; readonly lines: ScopedLines }) {
  const batch = deliveryBatches;
  const issues = db.selectDistinct({ line: exceptions.orderLineId }).from(exceptions)
    .where(and(eq(exceptions.status, 'open'), eq(exceptions.openedBy, actorId))).as('issues');
  const sent = movementSummary(db, { records: shipments, lines });
  const received = movementSummary(db, { records: receipts, lines });
  const notes = batchNotes(db);
  const canSummarize = and(
    isNull(orderLines.cancelledAt), isNull(issues.line), inArray(batch.status, trackedStatuses),
    sql`${sent.needsDetail} is not true and ${received.needsDetail} is not true`,
    ...[batch.dateBuyerConfirmed, batch.firstConfirmedDate, batch.dateFactoryRequired, batch.dateSupplierPromised]
      .map((date) => sql`(${date} is null or ${validBusinessDate(date)})`),
    sql`${batch.plannedQty} > 0 and ${batch.plannedQty} < 'Infinity'::numeric`,
  );
  const open = inArray(batch.status, BATCH_STATUSES.filter(isOpenBatch));
  const item = sql<0 | 1 | null>`case when ${canSummarize} then case
    when ${sent.legacy} or ${received.legacy} then 1
    when ${sent.batchId} is null and ${received.batchId} is null and ${open} then 1
    when ${sent.qty} = ${batch.plannedQty}::double precision and ${received.qty} = ${batch.plannedQty}::double precision then case
      when not (${inArray(batch.status, noteRequired)}) or ${notes.complete} then 0
      when ${notes.batchId} is null then 1 end
    end end`;
  return db.select({
    id: orderLines.id,
    item: item.as('item'),
  }).from(orderLines).innerJoin(batch, eq(orderLines.id, batch.orderLineId))
    .leftJoin(issues, eq(orderLines.id, issues.line))
    .leftJoin(sent, eq(batch.id, sent.batchId))
    .leftJoin(received, eq(batch.id, received.batchId))
    .leftJoin(notes, eq(batch.id, notes.batchId))
    .where(isNull(orderLines.buyerUserId));
}

export function unassignedSummary(db: AppDatabase, actorId: string) {
  const ids = unassignedLines(db, actorId);
  const batches = unassignedBatches(db, { actorId, lines: ids });
  const lines = db.select({
    id: sql<string>`id`.as('line_id'),
    count: sql`case when bool_and(item is not null) then sum(item) end`.as('line_count'),
  }).from(sql`(${batches} offset 0) as items`).groupBy(sql`id`).as('unassigned_lines');
  return db.$with('unassigned').as(db.with(ids).select({
    count: sql<number>`coalesce(sum(${lines.count}), 0)`.mapWith(Number).as('unassigned_count'),
    detailLineIds: sql<string[] | null>`array_agg(${lines.id}) filter (where ${lines.count} is null)`.as('detail_ids'),
  }).from(lines));
}
