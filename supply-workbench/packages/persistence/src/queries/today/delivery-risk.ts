import { readSnapshot } from '../read-snapshot.js';
import type { DeliveryRiskBatch, DeliveryRiskPage, DeliveryRiskRead, DeliveryRiskReason } from '@sw/application';
import { BATCH_STATUSES, isOpenBatch, localDate } from '@sw/domain';
import { and, asc, count, eq, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import type { AppDatabase } from '../../client.js';
import { users } from '../../schema/platform.js';
import { deliveryBatches, orderLines, purchaseOrders, receipts, shipments } from '../../schema/orders.js';
import { batchFulfillmentOf } from '../batch-delivery.js';
import { storeFilter } from '../store-progress/scope.js';

const PAGE_SIZE = 20;
const openStatuses = BATCH_STATUSES.filter(isOpenBatch);

export function listDeliveryRisks(db: AppDatabase, input: DeliveryRiskRead): Promise<DeliveryRiskPage> {
  return readSnapshot(db, (read) => riskPage(read, input));
}

async function riskPage(db: AppDatabase, input: DeliveryRiskRead): Promise<DeliveryRiskPage> {
  const overdue = lt(deliveryBatches.dateBuyerConfirmed, input.asOf);
  const late = lt(deliveryBatches.dateFactoryRequired, deliveryBatches.dateBuyerConfirmed);
  const where = and(
    inArray(deliveryBatches.status, openStatuses),
    isNull(orderLines.cancelledAt),
    notInArray(orderLines.stage, ['done', 'cancelled']),
    storeFilter({ store: input.store, line: orderLines.id, hasMaterialScope: true }),
    input.buyerId === undefined ? undefined : eq(orderLines.buyerUserId, input.buyerId),
    input.reason === 'overdue' ? overdue : input.reason === 'late' ? late : or(overdue, late),
  );
  const totals = db.select({ total: count() }).from(deliveryBatches)
    .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId)).where(where);
  const matching = db.select({
    batch: deliveryBatches, po: purchaseOrders.poRaw, name: orderLines.nameRaw, buyer: users.name,
    overdue: sql<boolean>`coalesce(${overdue}, false)`, late: sql<boolean>`coalesce(${late}, false)`,
  })
    .from(deliveryBatches)
    .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .leftJoin(users, eq(users.id, orderLines.buyerUserId))
    .where(where)
    .orderBy(asc(deliveryBatches.dateBuyerConfirmed), asc(deliveryBatches.orderLineId), asc(deliveryBatches.seq), asc(deliveryBatches.id));
  const [{ total = 0 } = {}] = await totals;
  const page = Math.min(input.page, Math.max(1, Math.ceil(total / PAGE_SIZE)));
  const rows = await matching.limit(PAGE_SIZE).offset((page - 1) * PAGE_SIZE);
  const items = await projectPage(db, rows);
  return { asOf: input.asOf, items, page: { page, pageSize: PAGE_SIZE, total } };
}

type Row = {
  readonly batch: typeof deliveryBatches.$inferSelect;
  readonly po: string | null;
  readonly name: string | null;
  readonly buyer: string | null;
  readonly overdue: boolean;
  readonly late: boolean;
};

async function projectPage(db: AppDatabase, rows: readonly Row[]): Promise<readonly DeliveryRiskBatch[]> {
  if (rows.length === 0) return [];
  const ids = rows.map(({ batch }) => batch.id);
  const sent = await db.select().from(shipments).where(inArray(shipments.batchId, ids));
  const received = await db.select().from(receipts).where(inArray(receipts.batchId, ids));
  return rows.flatMap(({ batch, po, name, buyer, overdue, late }) => {
    if (batch.dateBuyerConfirmed === null) return [];
    const confirmed = localDate(batch.dateBuyerConfirmed);
    const required = batch.dateFactoryRequired === null ? null : localDate(batch.dateFactoryRequired);
    const reasons: DeliveryRiskReason[] = [];
    if (overdue) reasons.push('overdue');
    if (late) reasons.push('late');
    const fulfillment = batchFulfillmentOf({
      batch, sent: sent.filter(({ batchId }) => batchId === batch.id), received: received.filter(({ batchId }) => batchId === batch.id),
    });
    return [{
      lineId: batch.orderLineId, batchId: batch.id, sequence: batch.seq,
      po, name, buyer, confirmed, required, reasons,
      unshipped: fulfillment.unshippedQty, inTransit: fulfillment.inTransitQty, received: fulfillment.receivedQty, unit: fulfillment.unit,
    }];
  });
}
