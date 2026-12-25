import { NotFoundError } from '@sw/application/errors';
import type { DeliveryBatch, DeliveryNote } from '@sw/domain';
import type { BatchWithRecords, DeliveryBatchRepository } from '../../../application/src/ports/delivery-batch-repository.js';
import type { MemoryBox } from './box.js';
import { idRepository } from './repository.js';

export function batchRepository(box: MemoryBox): DeliveryBatchRepository {
  const repo = idRepository(() => box.current.batches, '要货批次');
  return {
    ...repo,
    getWithRecords: (id) => batchWithRecords(box, id),
    lockWithRecords: (id) => batchWithRecords(box, id),
    listByOrderLine: async (orderLineId) => batchesOnLines(box, [orderLineId]),
    listByOrderLines: async (orderLineIds) => batchesOnLines(box, orderLineIds),
    listByOriginRef: async (ref) => batchesFromSlot(box, ref),
    lockDemandGeneration: async () => {},
    lockShipmentAdoption: async () => {},
    findAdoptedShipment: async (rowId) => adoptedShipment(box, rowId),
    findBatchIdOf: async (kind, recordId) => findBatchId({ box, kind, recordId }),
    saveWithRecords: async (records) => saveBatchRecords(box, records),
    freezeDemandSource: async () => {},
    saveWithRecordsConditional: async (records, expectedUpdatedAt) => {
      const current = box.current.batches.get(records.batch.id);
      if (current === undefined || current.updatedAt !== expectedUpdatedAt) return false;
      saveBatchRecords(box, records);
      return true;
    },
    remove: async (id) => removeBatch(box, id),
  };
}

function batchesOnLines(box: MemoryBox, orderLineIds: readonly string[]) {
  if (orderLineIds.length === 0) return [];
  const ids = new Set(orderLineIds);
  const matching: DeliveryBatch[] = [];
  for (const batch of box.current.batches.values()) {
    if (ids.has(batch.orderLineId)) matching.push(batch);
  }
  return matching;
}

function batchesFromSlot(
  box: MemoryBox,
  ref: { readonly rowId: string; readonly slotIndex: number },
) {
  return [...box.current.batches.values()].filter(
    (row) => row.originRef?.rowId === ref.rowId && row.originRef.slotIndex === ref.slotIndex,
  );
}

function adoptedShipment(box: MemoryBox, rowId: string) {
  const found = [...box.current.shipments.values()].find(
    (row) => row.factoryShipmentRowId === rowId && row.voidedAt === null,
  );
  return found === undefined ? undefined : { shipmentId: found.id, batchId: found.batchId };
}

async function batchWithRecords(box: MemoryBox, id: string): Promise<BatchWithRecords> {
  const batch = box.current.batches.get(id);
  if (batch === undefined) throw new NotFoundError('要货批次', id);
  return {
    batch,
    shipments: [...box.current.shipments.values()].filter((row) => row.batchId === id),
    receipts: [...box.current.receipts.values()].filter((row) => row.batchId === id),
    deliveryNote: [...box.current.deliveryNotes.values()].find((row) => row.batchId === id) ?? null,
    dateChanges: [...box.current.dateChanges.values()].filter((row) => row.batchId === id),
  };
}

function findBatchId({ box, kind, recordId }: { readonly box: MemoryBox; readonly kind: 'shipment' | 'receipt' | 'delivery_note'; readonly recordId: string }) {
  if (kind === 'shipment') return box.current.shipments.get(recordId)?.batchId;
  if (kind === 'receipt') return box.current.receipts.get(recordId)?.batchId;
  return box.current.deliveryNotes.get(recordId)?.batchId;
}

function saveBatchRecords(box: MemoryBox, records: BatchWithRecords): void {
  box.current.batches.set(records.batch.id, records.batch);
  replaceRows({ rows: box.current.shipments, batchId: records.batch.id, next: records.shipments });
  replaceRows({ rows: box.current.receipts, batchId: records.batch.id, next: records.receipts });
  replaceRows({ rows: box.current.dateChanges, batchId: records.batch.id, next: records.dateChanges });
  replaceNote({ box, batchId: records.batch.id, note: records.deliveryNote });
}

function removeBatch(box: MemoryBox, id: string): void {
  if (!box.current.batches.delete(id)) throw new NotFoundError('要货批次', id);
  replaceRows({ rows: box.current.shipments, batchId: id, next: [] });
  replaceRows({ rows: box.current.receipts, batchId: id, next: [] });
  replaceRows({ rows: box.current.dateChanges, batchId: id, next: [] });
  replaceNote({ box, batchId: id, note: null });
}

function replaceRows<T extends { readonly id: string; readonly batchId: string }>({ rows, batchId, next }: { readonly rows: Map<string, T>; readonly batchId: string; readonly next: readonly T[] }): void {
  for (const [key, row] of rows) {
    if (row.batchId === batchId) rows.delete(key);
  }
  for (const row of next) rows.set(row.id, row);
}

function replaceNote({ box, batchId, note }: { readonly box: MemoryBox; readonly batchId: string; readonly note: DeliveryNote | null }): void {
  for (const [key, row] of box.current.deliveryNotes) {
    if (row.batchId === batchId) box.current.deliveryNotes.delete(key);
  }
  if (note !== null) box.current.deliveryNotes.set(note.id, note);
}
