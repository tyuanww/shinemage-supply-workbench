import { and, eq, isNull } from 'drizzle-orm';
import type { AppDatabase } from '../../client.js';
import { deliveryNotes } from '../../schema/orders.js';

export async function hasActiveDeliveryNoteFile(db: AppDatabase, fileId: string): Promise<boolean> {
  const [note] = await db.select({ id: deliveryNotes.id }).from(deliveryNotes)
    .where(and(eq(deliveryNotes.fileId, fileId), isNull(deliveryNotes.voidedAt))).limit(1);
  return note !== undefined;
}
