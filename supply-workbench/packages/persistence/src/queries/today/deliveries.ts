import { sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { batchFulfillmentFromTotals, countsInRecordedQuantity, localDate, type LocalDate } from '@sw/domain';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, deliveryNotes, followUps, receipts, shipments } from '../../schema/orders.js';
import { batchFulfillmentOf } from '../batch-delivery.js';
import { independentVerified, validBusinessDate } from './movements.js';

type MovementTotals = {
  needsDetail: boolean;
  shippedQty: number;
  receivedQty: number;
  verifiedShippedQty: number;
  verifiedReceivedQty: number;
  lastShippedOn: string | null;
  lastReceivedOn: string | null;
  reviewCount: number;
  hasLegacyReceipt: boolean;
};

type NoteRow = { kind: 'note' } & Pick<typeof deliveryNotes.$inferSelect, 'batchId' | 'status' | 'voidedAt'>;
type ReminderRow = { kind: 'reminder'; batchId: string; reminder: typeof followUps.$inferSelect['reminder'] };
type DeliveryRow = { kind: 'movement'; batchId: string; totals: MovementTotals } | NoteRow | ReminderRow;

type ShipmentRow = { kind: 'shipment' } & Pick<typeof shipments.$inferSelect, 'batchId' | 'id' | 'qty' | 'fulfillment' | 'voidedAt' | 'shippedOn'>;
type ReceiptRow = { kind: 'receipt' } & Pick<typeof receipts.$inferSelect, 'batchId' | 'qty' | 'fulfillment' | 'voidedAt' | 'receivedOn'>;

function batchFilter(column: AnyPgColumn, ids: readonly string[] | undefined) {
  return ids === undefined ? sql`` : sql`and ${column} in (select unnest(${sql.param(ids)}::text[]))`;
}

function movementRows(records: typeof shipments | typeof receipts, ids: readonly string[] | undefined) {
  const isShipment = records === shipments;
  const date = isShipment ? shipments.shippedOn : receipts.receivedOn;
  const legacy = sql`${records.fulfillment} is null`;
  const normal = isShipment ? sql`true` : sql`${receipts.category} = 'normal'`;
  return sql`select ${records.batchId}, ${records.qty}, ${date} as day, ${isShipment}::boolean as sent,
    ${legacy} as legacy,
    (${validBusinessDate(date)} and ${records.qty} > 0 and ${records.qty} = trunc(${records.qty})
      and ((${legacy} and ${normal}) or (${independentVerified(records)}))) is not true as needs_detail
    from ${records} where ${records.voidedAt} is null ${batchFilter(records.batchId, ids)}`;
}

function movementTotals(ids: readonly string[] | undefined) {
  return sql`
    select batch_id as "batchId",
      bool_or(needs_detail) or sum(qty) > ${Number.MAX_SAFE_INTEGER} as "needsDetail",
      coalesce(sum(qty) filter (where sent), 0) as "shippedQty",
      coalesce(sum(qty) filter (where not sent), 0) as "receivedQty",
      coalesce(sum(qty) filter (where sent and not legacy), 0) as "verifiedShippedQty",
      coalesce(sum(qty) filter (where not sent and not legacy), 0) as "verifiedReceivedQty",
      max(day) filter (where sent) as "lastShippedOn",
      max(day) filter (where not sent) as "lastReceivedOn",
      count(*) filter (where legacy) as "reviewCount",
      bool_or(legacy and not sent) as "hasLegacyReceipt"
    from (${movementRows(shipments, ids)} union all ${movementRows(receipts, ids)}) as movements
    group by batch_id
  `;
}

function reminderRows(ids: readonly string[] | undefined) {
  if (ids?.length === 0) return sql``;
  return sql`union all (
    select distinct on (${followUps.batchId}) 'reminder', ${followUps.batchId},
      null, null, null, ${followUps.reminder}
    from ${followUps}
    where ${followUps.batchId} is not null and ${followUps.reminder} is not null ${batchFilter(followUps.batchId, ids)}
    order by ${followUps.batchId}, ${followUps.createdAt} desc, ${followUps.id} desc
  )`;
}

function addByBatch<Row extends { batchId: string }>(grouped: Map<string, Row[]>, row: Row) {
  const found = grouped.get(row.batchId);
  if (found === undefined) grouped.set(row.batchId, [row]);
  else found.push(row);
}

async function movementDetails(db: AppDatabase, ids: readonly string[]) {
  const sent = new Map<string, ShipmentRow[]>();
  const received = new Map<string, ReceiptRow[]>();
  if (ids.length === 0) return { sent, received };
  const { rows } = await db.execute<ShipmentRow | ReceiptRow>(sql`
    select 'shipment' as kind, batch_id as "batchId", id, qty, fulfillment, voided_at as "voidedAt",
      shipped_on as "shippedOn", null::date as "receivedOn"
    from ${shipments} where voided_at is null ${batchFilter(shipments.batchId, ids)}
    union all
    select 'receipt', batch_id, id, qty, fulfillment, voided_at, null, received_on
    from ${receipts} where voided_at is null ${batchFilter(receipts.batchId, ids)}
  `);
  for (const row of rows) {
    if (row.kind === 'shipment') addByBatch(sent, row);
    else addByBatch(received, row);
  }
  return { sent, received };
}

export async function deliveries(db: AppDatabase, { batchIds, reminderIds }: {
  readonly batchIds: readonly string[] | undefined;
  readonly reminderIds: readonly string[] | undefined;
}) {
  const { rows } = await db.execute<DeliveryRow>(sql`
    select 'movement' as kind, summary."batchId", row_to_json(summary) as totals,
      null::text as status, null::timestamptz as "voidedAt", null::jsonb as reminder
    from (${movementTotals(batchIds)}) summary
    union all
    select 'note', batch_id, null, status, voided_at, null
    from ${deliveryNotes} where voided_at is null ${batchFilter(deliveryNotes.batchId, batchIds)}
    ${reminderRows(reminderIds)}
  `);
  const totals = new Map<string, MovementTotals>();
  const detailIds: string[] = [];
  const notes = new Map<string, NoteRow[]>();
  const reminders = new Map<string, string>();
  for (const row of rows) {
    switch (row.kind) {
      case 'movement':
        if (row.totals.needsDetail) detailIds.push(row.batchId);
        else totals.set(row.batchId, row.totals);
        break;
      case 'note': addByBatch(notes, row); break;
      case 'reminder':
        if (row.reminder?.nextAt != null) reminders.set(row.batchId, row.reminder.nextAt);
        break;
    }
  }
  return { totals, notes, reminders, ...await movementDetails(db, detailIds) };
}

const emptyTotals = {
  shippedQty: 0, receivedQty: 0, verifiedShippedQty: 0, verifiedReceivedQty: 0,
  lastShippedOn: null, lastReceivedOn: null, reviewCount: 0, hasLegacyReceipt: false,
};

export function deliveryFacts(batch: Pick<typeof deliveryBatches.$inferSelect, 'id' | 'plannedQty' | 'plannedUnit'>, child: Awaited<ReturnType<typeof deliveries>>) {
  const sent = child.sent.get(batch.id) ?? [];
  const received = child.received.get(batch.id) ?? [];
  if (sent.length + received.length > 0) {
    const recordedShipments = recorded(sent, (row) => row.shippedOn);
    const recordedReceipts = recorded(received, (row) => row.receivedOn);
    return {
      shippedQty: recordedShipments.qty, receivedQty: recordedReceipts.qty,
      lastShippedOn: recordedShipments.latest, lastReceivedOn: recordedReceipts.latest,
      fulfillment: batchFulfillmentOf({ batch, sent, received }),
    };
  }
  const totals = child.totals.get(batch.id) ?? emptyTotals;
  return {
    shippedQty: totals.shippedQty, receivedQty: totals.receivedQty,
    lastShippedOn: totals.lastShippedOn === null ? null : localDate(totals.lastShippedOn),
    lastReceivedOn: totals.lastReceivedOn === null ? null : localDate(totals.lastReceivedOn),
    fulfillment: batchFulfillmentFromTotals({
      batch: { plannedQty: Number(batch.plannedQty), plannedUnit: batch.plannedUnit },
      verifiedShippedQty: totals.verifiedShippedQty,
      verifiedReceivedQty: totals.verifiedReceivedQty,
      hasUnknownMovement: totals.reviewCount > 0,
      hasUnknownReceipt: totals.hasLegacyReceipt,
      reviewCount: totals.reviewCount,
    }),
  };
}

function recorded<Row extends ShipmentRow | ReceiptRow>(rows: readonly Row[], date: (row: Row) => string) {
  let qty = 0;
  let latest: LocalDate | null = null;
  for (const row of rows) {
    if (!countsInRecordedQuantity(row)) continue;
    qty += Number(row.qty);
    const day = localDate(date(row));
    if (latest === null || day > latest) latest = day;
  }
  return { qty, latest };
}
