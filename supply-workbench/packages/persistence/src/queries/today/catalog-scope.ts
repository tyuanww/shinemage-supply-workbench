import { and, eq, inArray, isNull, or, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { TodayCatalogScope } from '../../../../application/src/ports/today-read-model.js';
import type { TodoExceptionSource } from '../../../../application/src/today/views.js';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, exceptions, orderLines, purchaseOrders } from '../../schema/orders.js';
import { parties } from '../../schema/platform.js';

export type CatalogDatabase = Pick<AppDatabase, 'select' | 'selectDistinctOn'>;

type CatalogFilters = {
  readonly line?: SQL | undefined;
  readonly batch?: SQL | undefined;
  readonly order?: SQL | undefined;
  readonly party?: SQL | undefined;
  readonly forBatch: (column: AnyPgColumn) => SQL | undefined;
  readonly openExceptions: () => PromiseLike<readonly TodoExceptionSource[]>;
};

function exceptionRows(db: CatalogDatabase, scope: TodayCatalogScope) {
  const open = eq(exceptions.status, 'open');
  const openedBy = scope.kind === 'all' ? undefined : eq(exceptions.openedBy, scope.actorId);
  const lineOwner = scope.kind === 'inbox' ? mineOrUnassigned(scope.actorId) : undefined;
  return db.select({
    id: exceptions.id, orderLineId: exceptions.orderLineId, batchId: exceptions.batchId,
    type: exceptions.type, note: exceptions.note, openedBy: exceptions.openedBy,
  }).from(exceptions).leftJoin(orderLines, eq(exceptions.orderLineId, orderLines.id))
    .where(and(open, openedBy, lineOwner));
}

export function catalogFilters(db: CatalogDatabase, scope: TodayCatalogScope): CatalogFilters {
  const openExceptions = () => scope.kind === 'personal' ? Promise.resolve([]) : exceptionRows(db, scope);
  if (scope.kind === 'all') return { forBatch: () => undefined, openExceptions };
  const owner = scope.kind === 'personal' ? eq(orderLines.buyerUserId, scope.actorId) : mineOrUnassigned(scope.actorId);
  const ownedLines = db.select({ id: orderLines.id }).from(orderLines).where(owner);
  const visibleExceptions = scope.kind === 'personal' ? undefined : exceptionRows(db, scope).as('today_exceptions');
  const line = or(owner, visibleExceptions === undefined ? undefined : inArray(orderLines.id,
    db.select({ id: visibleExceptions.orderLineId }).from(visibleExceptions)));
  const batch = or(inArray(deliveryBatches.orderLineId, ownedLines), visibleExceptions === undefined ? undefined : inArray(deliveryBatches.id,
    db.select({ id: visibleExceptions.batchId }).from(visibleExceptions)));
  const order = inArray(purchaseOrders.id, db.select({ id: orderLines.purchaseOrderId }).from(orderLines).where(line));
  const party = or(
    inArray(parties.id, db.select({ id: deliveryBatches.receiverPartyId }).from(deliveryBatches).where(batch)),
    inArray(parties.id, db.select({ id: purchaseOrders.supplierPartyId }).from(purchaseOrders).where(order)),
  );
  const batchIds = db.select({ id: deliveryBatches.id }).from(deliveryBatches).where(batch);
  return { line, batch, order, party, forBatch: (column) => inArray(column, batchIds), openExceptions };
}

function mineOrUnassigned(actorId: string) {
  return or(eq(orderLines.buyerUserId, actorId), isNull(orderLines.buyerUserId));
}
