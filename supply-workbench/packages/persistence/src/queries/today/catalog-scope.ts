import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { TodayCatalogScope } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, exceptions, orderLines, purchaseOrders } from '../../schema/orders.js';
import { parties } from '../../schema/platform.js';

function mineOrUnassigned(actorId: string) {
  return or(eq(orderLines.buyerUserId, actorId), isNull(orderLines.buyerUserId));
}

export function byId(column: AnyPgColumn, values: readonly (string | null)[]): SQL {
  const ids = [...new Set(values.filter((id) => id !== null))];
  return sql`${column} = any(${sql.param(ids)}::text[])`;
}

async function exceptionRows(db: AppDatabase, scope: TodayCatalogScope) {
  if (scope.kind === 'personal') return [];
  const open = eq(exceptions.status, 'open');
  const openedBy = scope.kind === 'all' ? undefined : eq(exceptions.openedBy, scope.actorId);
  const lineOwner = scope.kind === 'inbox' ? mineOrUnassigned(scope.actorId) : undefined;
  return db.select({
    id: exceptions.id, orderLineId: exceptions.orderLineId, batchId: exceptions.batchId,
    type: exceptions.type, note: exceptions.note, openedBy: exceptions.openedBy,
  }).from(exceptions).leftJoin(orderLines, eq(exceptions.orderLineId, orderLines.id))
    .where(and(open, openedBy, lineOwner));
}

const lineFields = {
  id: orderLines.id, lane: orderLines.lane, purchaseOrderId: orderLines.purchaseOrderId,
  buyerUserId: orderLines.buyerUserId, nameRaw: orderLines.nameRaw, itemCodeRaw: orderLines.itemCodeRaw,
  barcodeRaw: orderLines.barcodeRaw, cancelledAt: orderLines.cancelledAt,
};

const batchFields = {
  id: deliveryBatches.id, orderLineId: deliveryBatches.orderLineId, seq: deliveryBatches.seq,
  status: deliveryBatches.status, plannedQty: deliveryBatches.plannedQty, plannedUnit: deliveryBatches.plannedUnit,
  receiverPartyId: deliveryBatches.receiverPartyId, dateBuyerConfirmed: deliveryBatches.dateBuyerConfirmed, firstConfirmedDate: deliveryBatches.firstConfirmedDate,
  dateFactoryRequired: deliveryBatches.dateFactoryRequired, dateSupplierPromised: deliveryBatches.dateSupplierPromised,
};

const orderFields = {
  id: purchaseOrders.id, poRaw: purchaseOrders.poRaw, poFormat: purchaseOrders.poFormat,
  supplierPartyId: purchaseOrders.supplierPartyId,
};

export type CatalogRows = Awaited<ReturnType<typeof catalogScope>>;

export async function catalogScope(db: AppDatabase, scope: TodayCatalogScope) {
  const isAll = scope.kind === 'all';
  const openExceptions = await exceptionRows(db, scope);
  const owner = scope.kind === 'personal' ? eq(orderLines.buyerUserId, scope.actorId) : mineOrUnassigned(scope.actorId);
  const scopedLines = await db.select(lineFields).from(orderLines).where(isAll ? undefined : owner);
  const exceptionLineIds = isAll ? [] : missingIds(scopedLines, openExceptions.map((row) => row.orderLineId));
  const lines = exceptionLineIds.length === 0 ? scopedLines : scopedLines.concat(
    await db.select(lineFields).from(orderLines).where(byId(orderLines.id, exceptionLineIds)),
  );
  const scopedHeads = await db.select(batchFields).from(deliveryBatches)
    .where(isAll ? undefined : byId(deliveryBatches.orderLineId, scopedLines.map((row) => row.id)));
  const exceptionBatchIds = isAll ? [] : missingIds(scopedHeads, openExceptions.map((row) => row.batchId));
  const heads = exceptionBatchIds.length === 0 ? scopedHeads : scopedHeads.concat(
    await db.select(batchFields).from(deliveryBatches).where(byId(deliveryBatches.id, exceptionBatchIds)),
  );
  const orders = await db.select(orderFields).from(purchaseOrders)
    .where(isAll ? undefined : byId(purchaseOrders.id, lines.map((row) => row.purchaseOrderId)));
  const names = await db.select({ id: parties.id, displayName: parties.displayName }).from(parties)
    .where(isAll ? undefined : byId(parties.id, [
      ...heads.map((head) => head.receiverPartyId), ...orders.map((order) => order.supplierPartyId),
    ]));
  return { lines, heads, orders, names, openExceptions };
}

function missingIds(rows: readonly { readonly id: string }[], references: readonly (string | null)[]): string[] {
  if (references.length === 0) return [];
  const present = new Set(rows.map(({ id }) => id));
  return references.filter((id): id is string => id !== null && !present.has(id));
}
