import { BATCH_STATUSES, NOTE_STATUSES, isBatchNoteMissing, isOpenBatch, tracksBatchFulfillment } from '@sw/domain';
import { and, eq, getTableName, inArray, isNull, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, deliveryNotes, exceptions, orderLines, receipts, shipments } from '../../schema/orders.js';
import { independentVerified, validBusinessDate } from './movements.js';

type Movements = typeof shipments | typeof receipts;

function nullFraction(column: AnyPgColumn) {
  return sql`(select null_frac from pg_catalog.pg_stats
    where schemaname = current_schema() and tablename = ${getTableName(column.table)}
      and attname = ${column.name} and not inherited)`;
}

export type UnassignedScope = { readonly ids: readonly string[] | null; readonly dense: boolean };

export function unassignedProbe() {
  const limit = 256;
  return sql`union all select null, null,
    case when count(*) <= ${limit} then array_agg(id) end,
    count(*) > ${limit} and (${nullFraction(orderLines.buyerUserId)} > 0.5) is true
    from (select ${orderLines.id}, ${orderLines.buyerUserId} from ${orderLines}
      order by ${orderLines.buyerUserId} desc nulls first limit ${limit + 1}) sample
    where buyer_user_id is null having count(*) > 0`;
}

function selectedLines({ ids }: MovementScope) {
  return and(isNull(orderLines.buyerUserId), ids === null ? undefined : sql`${orderLines.id} = any(${sql.param(ids)}::text[])`);
}

const movementPriority = { verified: sql`0`, legacy: sql`1`, detail: sql`2` };

const trackedStatuses = BATCH_STATUSES.filter(tracksBatchFulfillment);
const openStatuses = BATCH_STATUSES.filter(isOpenBatch);
const noteRequired = trackedStatuses.filter((status) => isBatchNoteMissing({ status, noteStatus: 'missing' }));
const returnedNotes = NOTE_STATUSES.filter((status) => status !== 'missing');

function hasNonLegacyOrInvalidDate(records: Movements) {
  const date = records === shipments ? shipments.shippedOn : receipts.receivedOn;
  return sql`exists(select 1 from ${records} where ${records.voidedAt} is null
    and (${records.fulfillment} is not null or not (${validBusinessDate(date)})))`;
}

function legacyOnly(db: AppDatabase) {
  const batch = deliveryBatches;
  const trackedNonOpen = trackedStatuses.filter((status) => !isOpenBatch(status));
  const skip = sql<boolean>`case
    when ${nullFraction(shipments.fulfillment)} = 1 and ${nullFraction(receipts.fulfillment)} = 1
      and not exists(select 1 from ${batch} where ${inArray(batch.status, trackedNonOpen)})
    then not ${hasNonLegacyOrInvalidDate(shipments)} and not ${hasNonLegacyOrInvalidDate(receipts)}
    else false end`;
  return db.$with('legacy_only', { skip: skip.as('skip') }).as(sql`select ${skip} as skip`);
}

type MovementScope = {
  readonly ids: readonly string[] | null;
  readonly legacy: ReturnType<typeof legacyOnly> | null;
};

function movementSummary(db: AppDatabase, { records, scope }: { readonly records: Movements; readonly scope: MovementScope }) {
  const isShipment = records === shipments;
  const date = isShipment ? shipments.shippedOn : receipts.receivedOn;
  const prefix = isShipment ? 'sent' : 'received';
  const batch = deliveryBatches;
  const verified = sql`${independentVerified(records)} and ${records.fulfillment}->>'unit' = ${batch.plannedUnit}`;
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
  const base = db.select(fields).from(records).innerJoin(batch, eq(records.batchId, batch.id));
  const active = isNull(records.voidedAt);
  const rows = scope.ids !== null
    ? base.where(and(active, sql`${batch.orderLineId} = any(${sql.param(scope.ids)}::text[])`))
    : scope.legacy !== null
      ? base.where(and(active, sql`not (select ${scope.legacy.skip} from ${scope.legacy})`))
      : base.innerJoin(orderLines, eq(orderLines.id, batch.orderLineId)).where(and(active, isNull(orderLines.buyerUserId)));

  return db.select({
    batchId: sql<string>`batch_id`.as(prefix + '_batch_id'),
    needsDetail: sql<boolean>`max(state) = ${movementPriority.detail}`.as(prefix + '_detail'),
    legacy: sql<boolean>`max(state) = ${movementPriority.legacy}`.as(prefix + '_legacy'),
    qty: sql<number>`sum(qty)`.as(prefix + '_qty'),
  }).from(sql`(${rows} offset 0) as movements`).groupBy(sql`batch_id`).as(prefix + '_summary');
}

function batchNotes(db: AppDatabase, scope: MovementScope) {
  const batch = deliveryBatches;
  return db.select({
    batchId: deliveryNotes.batchId,
    complete: sql<boolean>`count(*) = 1 and bool_and(${inArray(deliveryNotes.status, returnedNotes)})`.as('complete'),
  }).from(deliveryNotes)
    .innerJoin(batch, eq(deliveryNotes.batchId, batch.id))
    .innerJoin(orderLines, eq(batch.orderLineId, orderLines.id))
    .where(and(selectedLines(scope), isNull(deliveryNotes.voidedAt), inArray(batch.status, noteRequired)))
    .groupBy(deliveryNotes.batchId).as('notes');
}

function unassignedBatches(db: AppDatabase, { actorId, scope, identity }: {
  readonly actorId: string;
  readonly scope: MovementScope;
  readonly identity: 'line' | 'batch';
}) {
  const batch = deliveryBatches;
  const issues = db.selectDistinct({ line: exceptions.orderLineId }).from(exceptions)
    .where(and(eq(exceptions.status, 'open'), eq(exceptions.openedBy, actorId))).as('issues');
  const sent = movementSummary(db, { records: shipments, scope });
  const received = movementSummary(db, { records: receipts, scope });
  const notes = batchNotes(db, scope);
  const canSummarize = and(
    isNull(orderLines.cancelledAt), isNull(issues.line), inArray(batch.status, trackedStatuses),
    sql`${sent.needsDetail} is not true and ${received.needsDetail} is not true`,
    ...[batch.dateBuyerConfirmed, batch.firstConfirmedDate, batch.dateFactoryRequired, batch.dateSupplierPromised]
      .map((date) => sql`(${date} is null or ${validBusinessDate(date)})`),
    sql`${batch.plannedQty} > 0 and ${batch.plannedQty} < 'Infinity'::numeric`,
  );
  const open = inArray(batch.status, openStatuses);
  const item = sql<0 | 1 | null>`case when ${canSummarize} then case
    when ${sent.legacy} or ${received.legacy} then 1
    when ${sent.batchId} is null and ${received.batchId} is null and ${open} then 1
    when ${sent.qty} = ${batch.plannedQty}::double precision and ${received.qty} = ${batch.plannedQty}::double precision then case
      when not (${inArray(batch.status, noteRequired)}) or ${notes.complete} then 0
      when ${notes.batchId} is null then 1 end
    end end`;
  return db.select({
    id: identity === 'batch' ? batch.id : orderLines.id,
    item: item.as('item'),
  }).from(orderLines).innerJoin(batch, eq(orderLines.id, batch.orderLineId))
    .leftJoin(issues, eq(orderLines.id, issues.line))
    .leftJoin(sent, eq(batch.id, sent.batchId))
    .leftJoin(received, eq(batch.id, received.batchId))
    .leftJoin(notes, eq(batch.id, notes.batchId))
    .where(selectedLines(scope));
}

type UnassignedSelection = { readonly actorId: string; readonly scope: UnassignedScope };

function classifyUnassigned(db: AppDatabase, { actorId, scope, identity }: UnassignedSelection & { readonly identity: 'line' | 'batch' }) {
  const legacy = scope.dense ? legacyOnly(db) : null;
  const batches = unassignedBatches(db, { actorId, scope: { ids: scope.ids, legacy }, identity });
  return { batches, context: legacy === null ? [] : [legacy] };
}

export function unassignedBadgeIds(db: AppDatabase, selection: UnassignedSelection & { readonly limit: number }) {
  const { batches, context } = classifyUnassigned(db, { ...selection, identity: 'batch' });
  const items = db.$with('unassigned_badge_items').as(batches);
  const ids = sql`(
    select ${items.id} from ${items} where ${items.item} is null
    union all (select ${items.id} from ${items} where ${items.item} = 1 limit ${selection.limit})
  )`;
  return { ids, context: [...context, items] };
}

export function unassignedSummary(db: AppDatabase, selection: UnassignedSelection) {
  const { batches, context } = classifyUnassigned(db, { ...selection, identity: 'line' });
  const lines = db.select({
    id: sql<string>`id`.as('line_id'),
    count: sql`case when bool_and(item is not null) then sum(item) end`.as('line_count'),
  }).from(sql`(${batches} offset 0) as items`).groupBy(sql`id`).as('unassigned_lines');
  return db.$with('unassigned').as(db.with(...context).select({
    count: sql<number>`coalesce(sum(${lines.count}), 0)`.mapWith(Number).as('unassigned_count'),
    detailLineIds: sql<string[] | null>`array_agg(${lines.id}) filter (where ${lines.count} is null)`.as('detail_ids'),
  }).from(lines));
}
