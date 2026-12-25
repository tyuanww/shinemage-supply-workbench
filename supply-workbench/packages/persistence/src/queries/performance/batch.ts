import { BATCH_STATUSES, LANES, countsInRecordedQuantity, isOpenBatch, localDate, type LocalDate } from '@sw/domain';
import { entityId, entityIdOrNull } from '../../mappers/id.js';
import { instant, instantOrNull } from '../../mappers/time.js';
import { deliveryBatches, deliveryNotes, orderLines, purchaseOrders, receipts, shipments } from '../../schema/orders.js';

export const openBatchStatuses = BATCH_STATUSES.filter(isOpenBatch);
export type BatchRow = Pick<typeof deliveryBatches.$inferSelect,
  'id' | 'seq' | 'status' | 'firstConfirmedDate' | 'dateBuyerConfirmed' | 'statusChangedAt' | 'cancelledAt' | 'closedAt' | 'receiverPartyId'>;
export type LineRow = Pick<typeof orderLines.$inferSelect, 'id' | 'lane' | 'buyerUserId' | 'nameRaw'>;
export type OrderRow = Pick<typeof purchaseOrders.$inferSelect, 'poRaw' | 'supplierPartyId'>;
export type ReceiptRow = Pick<typeof receipts.$inferSelect, 'batchId' | 'receivedOn' | 'voidedAt' | 'fulfillment'>;
export type ShipmentRow = Pick<typeof shipments.$inferSelect, 'batchId' | 'shippedOn' | 'voidedAt' | 'fulfillment'>;
export type NoteRow = Pick<typeof deliveryNotes.$inferSelect, 'batchId' | 'returnedOn' | 'voidedAt'>;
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

export function byBatchId<Row extends { readonly batchId: string }>(rows: readonly Row[]): Map<string, Row[]> {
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
}) {
  const { row, line, order, records: { sent, received, notes } } = input;
  return {
    id: entityId(row.id),
    status: batchStatusOf(row.status),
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
  };
}

function noteOf(rows: readonly NoteRow[]): LocalDate | null {
  const active = rows.find((row) => row.voidedAt === null && row.returnedOn !== null);
  return active?.returnedOn === undefined || active.returnedOn === null ? null : localDate(active.returnedOn);
}

export function dateOrNull(value: string | null): LocalDate | null {
  return value === null ? null : localDate(value);
}

export function batchStatusOf(value: string) {
  return oneOf({ values: BATCH_STATUSES, value, label: '批次状态' });
}

function oneOf<T extends string>({ values, value, label }: { readonly values: readonly T[]; readonly value: string; readonly label: string }): T {
  for (const item of values) if (item === value) return item;
  throw new Error(`认不出的${label}: ${value}`);
}
