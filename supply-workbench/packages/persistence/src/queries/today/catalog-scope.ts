import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { TodayCatalogScope } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, exceptions, orderLines, purchaseOrders } from '../../schema/orders.js';
import { parties } from '../../schema/platform.js';

function mineOrUnassigned(actorId: string) {
  return or(eq(orderLines.buyerUserId, actorId), isNull(orderLines.buyerUserId));
}

function byId(column: AnyPgColumn, values: readonly (string | null)[]): SQL {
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

interface CatalogRows {
  readonly lines: (typeof orderLines.$inferSelect)[];
  readonly heads: (typeof deliveryBatches.$inferSelect)[];
  readonly orders: (typeof purchaseOrders.$inferSelect)[];
  readonly names: Pick<typeof parties.$inferSelect, 'id' | 'displayName'>[];
  readonly openExceptions: Awaited<ReturnType<typeof exceptionRows>>;
  readonly forBatch: (column: AnyPgColumn) => SQL | undefined;
}

export async function catalogScope(db: AppDatabase, scope: TodayCatalogScope): Promise<CatalogRows> {
  const isAll = scope.kind === 'all';
  const openExceptions = await exceptionRows(db, scope);
  const owner = scope.kind === 'personal' ? eq(orderLines.buyerUserId, scope.actorId) : mineOrUnassigned(scope.actorId);
  const lines = await db.select().from(orderLines).where(isAll ? undefined : or(
    owner, byId(orderLines.id, openExceptions.map((row) => row.orderLineId)),
  ));
  const heads = await db.select().from(deliveryBatches).where(isAll ? undefined : or(
    byId(deliveryBatches.orderLineId, lines.filter((row) => row.buyerUserId === scope.actorId || row.buyerUserId === null).map((row) => row.id)),
    byId(deliveryBatches.id, openExceptions.map((row) => row.batchId)),
  ));
  const orders = await db.select().from(purchaseOrders)
    .where(isAll ? undefined : byId(purchaseOrders.id, lines.map((row) => row.purchaseOrderId)));
  const names = await db.select({ id: parties.id, displayName: parties.displayName }).from(parties)
    .where(isAll ? undefined : byId(parties.id, [
      ...heads.map((head) => head.receiverPartyId), ...orders.map((order) => order.supplierPartyId),
    ]));
  const batchIds = isAll ? undefined : sql.param(heads.map((row) => row.id));
  const forBatch = (column: AnyPgColumn) => batchIds === undefined ? undefined : sql`${column} = any(${batchIds}::text[])`;
  return { lines, heads, orders, names, openExceptions, forBatch };
}
