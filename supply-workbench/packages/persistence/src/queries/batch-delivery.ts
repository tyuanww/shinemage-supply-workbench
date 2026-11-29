import { batchFulfillment, noteStatus } from '@sw/domain';
import type { deliveryBatches, deliveryNotes, receipts, shipments } from '../schema/orders.js';

export function batchFulfillmentOf({ batch, sent, received }: {
  readonly batch: Pick<typeof deliveryBatches.$inferSelect, 'plannedQty' | 'plannedUnit'>;
  readonly sent: readonly Pick<typeof shipments.$inferSelect, 'id' | 'qty' | 'fulfillment' | 'voidedAt'>[];
  readonly received: readonly Pick<typeof receipts.$inferSelect, 'qty' | 'fulfillment' | 'voidedAt'>[];
}) {
  return batchFulfillment({
    batch: { plannedQty: Number(batch.plannedQty), plannedUnit: batch.plannedUnit },
    shipments: sent.map((row) => ({ ...row, qty: Number(row.qty) })),
    receipts: received.map((row) => ({ ...row, qty: Number(row.qty) })),
  });
}

export function batchNoteStatus(notes: readonly Pick<typeof deliveryNotes.$inferSelect, 'status' | 'voidedAt'>[]) {
  const row = notes.find((item) => item.voidedAt === null);
  if (row === undefined || row.status === 'missing') return 'missing';
  return noteStatus({ status: row.status === 'verified' ? 'verified' : 'returned', voidedAt: null });
}
