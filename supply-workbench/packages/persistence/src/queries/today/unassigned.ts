import { BATCH_STATUSES, isOpenBatch } from '@sw/domain';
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

function movementCandidates(db: AppDatabase, records: Movements) {
  const isShipment = records === shipments;
  const date = isShipment ? shipments.shippedOn : receipts.receivedOn;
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
    and ${validBusinessDate(date)} and ${independent}`;

  const rows = db.select({
    batchId: records.batchId,
    complete: sql<boolean>`(${verified} and ${records.qty} = ${batch.plannedQty}
      and ${records.fulfillment}->>'unit' = ${batch.plannedUnit}) is true`.as('complete'),
  }).from(records)
    .innerJoin(batch, eq(records.batchId, batch.id))
    .innerJoin(orderLines, eq(batch.orderLineId, orderLines.id))
    .where(and(isNull(records.voidedAt), isNull(orderLines.buyerUserId),
      sql`(${records.fulfillment} is not null or not (${validBusinessDate(date)}))`));
  return db.select({
    batchId: sql<string>`batch_id`.as('candidate_id'),
    valid: sql<boolean>`count(*) = 1 and bool_and(complete)`.as('valid'),
  }).from(sql`(${rows} offset 0) as movements`).groupBy(sql`batch_id`).as('candidates');
}

function movementSummary(db: AppDatabase, records: Movements) {
  const isShipment = records === shipments;
  const batches = movementCandidates(db, records);
  return db.select({
    batchId: sql<string>`${batches.batchId}`.as(isShipment ? 'sent_batch_id' : 'received_batch_id'),
    settled: sql<boolean>`bool_and(${batches.valid}) and count(${records.id}) = 0`.as(isShipment ? 'sent' : 'received'),
  }).from(batches).leftJoin(records, and(
    eq(batches.batchId, records.batchId), isNull(records.voidedAt), isNull(records.fulfillment),
  )).groupBy(batches.batchId).as(isShipment ? 'sent_summary' : 'received_summary');
}

function receivedNotes(db: AppDatabase) {
  const batch = deliveryBatches;
  return db.select({
    batchId: deliveryNotes.batchId,
    complete: sql<boolean>`count(*) = 1 and bool_and(${deliveryNotes.status} in ('returned', 'verified'))`.as('complete'),
  }).from(deliveryNotes)
    .innerJoin(batch, eq(deliveryNotes.batchId, batch.id))
    .innerJoin(orderLines, eq(batch.orderLineId, orderLines.id))
    .where(and(isNull(orderLines.buyerUserId), isNull(deliveryNotes.voidedAt), eq(batch.status, 'received')))
    .groupBy(deliveryNotes.batchId).as('notes');
}

function unassignedBatches(db: AppDatabase, actorId: string) {
  const batch = deliveryBatches;
  const issues = db.selectDistinct({ line: exceptions.orderLineId }).from(exceptions)
    .where(and(eq(exceptions.status, 'open'), eq(exceptions.openedBy, actorId))).as('issues');
  const sent = movementSummary(db, shipments);
  const received = movementSummary(db, receipts);
  const notes = receivedNotes(db);
  const canSummarize = and(
    isNull(orderLines.cancelledAt), isNull(issues.line),
    ...[batch.dateBuyerConfirmed, batch.firstConfirmedDate, batch.dateFactoryRequired, batch.dateSupplierPromised]
      .map((date) => sql`(${date} is null or ${validBusinessDate(date)})`),
    sql`${batch.plannedQty} > 0 and ${batch.plannedQty} < 'Infinity'::numeric`,
  );
  const open = inArray(batch.status, BATCH_STATUSES.filter(isOpenBatch));
  const item = sql<0 | 1 | null>`case when ${canSummarize} then case
    when ${sent.batchId} is null and ${received.batchId} is null and ${open} then 1
    when ${sent.settled} and ${received.settled} then case
      when ${batch.status} = 'confirmed' then 0
      when ${batch.status} = 'received' and ${notes.batchId} is null then 1
      when ${batch.status} = 'received' and ${notes.complete} then 0 end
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
  const batches = unassignedBatches(db, actorId);
  const lines = db.select({
    id: sql<string>`id`.as('line_id'),
    count: sql`case when bool_and(item is not null) then sum(item) end`.as('line_count'),
  }).from(sql`(${batches} offset 0) as items`).groupBy(sql`id`).as('unassigned_lines');
  return db.$with('unassigned').as(db.select({
    count: sql<number>`coalesce(sum(${lines.count}), 0)`.mapWith(Number).as('unassigned_count'),
    detailLineIds: sql<string[] | null>`array_agg(${lines.id}) filter (where ${lines.count} is null)`.as('detail_ids'),
  }).from(lines));
}
