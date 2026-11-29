import { BATCH_STATUSES, LANES, countsInRecordedQuantity, isOpenBatch, localDate, type LocalDate } from '@sw/domain';
import { entityId, entityIdOrNull } from '../../mappers/id.js';
import { instant, instantOrNull } from '../../mappers/time.js';
import { deliveryBatches, deliveryNotes, orderLines, purchaseOrders, receipts, shipments } from '../../schema/orders.js';
import { batchFulfillmentOf, batchNoteStatus } from '../batch-delivery.js';

export type BatchRow = Pick<typeof deliveryBatches.$inferSelect,
  'id' | 'orderLineId' | 'seq' | 'status' | 'firstConfirmedDate' | 'dateBuyerConfirmed' | 'statusChangedAt' | 'cancelledAt' | 'closedAt' | 'receiverPartyId' | 'plannedQty' | 'plannedUnit'>;
export type LineRow = Pick<typeof orderLines.$inferSelect, 'id' | 'purchaseOrderId' | 'lane' | 'buyerUserId' | 'cancelledAt' | 'stage' | 'nameRaw' | 'barcodeRaw'>;
export type OrderRow = Pick<typeof purchaseOrders.$inferSelect, 'id' | 'poRaw' | 'supplierPartyId' | 'supplierRaw'>;
export type ReceiptRow = Pick<typeof receipts.$inferSelect, 'batchId' | 'receivedOn' | 'voidedAt' | 'qty' | 'fulfillment'>;
export type ShipmentRow = Pick<typeof shipments.$inferSelect, 'id' | 'batchId' | 'shippedOn' | 'voidedAt' | 'qty' | 'fulfillment'>;
export type NoteRow = Pick<typeof deliveryNotes.$inferSelect, 'batchId' | 'returnedOn' | 'voidedAt' | 'status'>;
type BatchRecords = { readonly sent: readonly ShipmentRow[]; readonly received: readonly ReceiptRow[]; readonly notes: readonly NoteRow[] };

export function recordsByBatch(rows: { readonly shipments: readonly ShipmentRow[]; readonly receipts: readonly ReceiptRow[]; readonly notes: readonly NoteRow[] }) {
  const shipments = byBatchId(rows.shipments);
  const receipts = byBatchId(rows.receipts);
  const notes = byBatchId(rows.notes);
  return (batchId: string): BatchRecords => ({
    sent: shipments.get(batchId) ?? [],
    received: receipts.get(batchId) ?? [],
    notes: notes.get(batchId) ?? [],
  });
}

function byBatchId<Row extends { readonly batchId: string }>(rows: readonly Row[]): Map<string, Row[]> {
  const byId = new Map<string, Row[]>();
  for (const row of rows) {
    const batch = byId.get(row.batchId);
    if (batch === undefined) byId.set(row.batchId, [row]);
    else batch.push(row);
  }
  return byId;
}

export function toBatchFacts(input: {
  readonly row: BatchRow;
  readonly line: LineRow;
  readonly order: OrderRow;
  readonly records: BatchRecords;
  readonly includeBatchDelivery?: boolean;
}) {
  const { row, line, order, records: { sent, received, notes } } = input;
  const status = oneOf({ values: BATCH_STATUSES, value: row.status, label: '批次状态' });
  return {
    kpi: {
      id: entityId(row.id),
      status,
      lane: oneOf({ values: LANES, value: line.lane, label: '线路' }),
      firstConfirmedDate: dateOrNull(row.firstConfirmedDate),
      dateBuyerConfirmed: dateOrNull(row.dateBuyerConfirmed),
      statusChangedAt: instant(row.statusChangedAt),
      cancelledAt: instantOrNull(row.cancelledAt),
      closedAt: instantOrNull(row.closedAt),
      buyerUserId: entityIdOrNull(line.buyerUserId),
      supplierPartyId: entityIdOrNull(order.supplierPartyId),
      receiverPartyId: entityId(row.receiverPartyId),
      receipts: received.filter(countsInRecordedQuantity).map((item) => ({ receivedOn: localDate(item.receivedOn), voidedAt: instantOrNull(item.voidedAt) })),
      shipments: sent.filter(countsInRecordedQuantity).map((item) => ({ shippedOn: localDate(item.shippedOn), voidedAt: instantOrNull(item.voidedAt) })),
      noteReturnedOn: noteOf(notes),
    },
    delivery: input.includeBatchDelivery === true && isOpenBatch(status) ? {
      fulfillment: batchFulfillmentOf({ batch: row, sent, received }),
      noteStatus: batchNoteStatus(notes),
      isLineCancelled: line.cancelledAt !== null,
    } : undefined,
  };
}

function noteOf(rows: readonly NoteRow[]): LocalDate | null {
  const active = rows.find((row) => row.voidedAt === null && row.returnedOn !== null);
  return active?.returnedOn === undefined || active.returnedOn === null ? null : localDate(active.returnedOn);
}

function dateOrNull(value: string | null): LocalDate | null {
  return value === null ? null : localDate(value);
}

function oneOf<T extends string>({ values, value, label }: { readonly values: readonly T[]; readonly value: string; readonly label: string }): T {
  for (const item of values) if (item === value) return item;
  throw new Error(`认不出的${label}: ${value}`);
}
