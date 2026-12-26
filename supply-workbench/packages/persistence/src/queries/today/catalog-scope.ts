import { and, eq, getTableName, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { TodayCatalogScope } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { deliveryBatches, exceptions, orderLines, purchaseOrders } from '../../schema/orders.js';
import { parties } from '../../schema/platform.js';

function mineOrUnassigned(actorId: string) {
  return sql`(${orderLines.buyerUserId} = ${actorId} or ${orderLines.buyerUserId} is null)`;
}

export function byId(column: AnyPgColumn, values: readonly (string | null)[]): SQL {
  const ids = [...new Set(values.filter((id) => id !== null))];
  return sql`${column} = any(${sql.param(ids)}::text[])`;
}

type IdBounds = readonly [lower: string, upper: string];

// 两列沿用数据库排序规则。只在一行携带边界，避免每个订单行重复传输。
function idBounds(column: AnyPgColumn, name: string) {
  return sql<IdBounds | null>`case when row_number() over () = 1
    then array[min(${column}) over (), max(${column}) over ()] end`.as(name);
}

// 键交错时让原有 ANY 查询自主选择顺扫或点查。只有独占局部区间才提示范围。
function exclusiveRange(key: AnyPgColumn, { bounds, owner, partial, globalKey }: {
  readonly partial: SQL.Aliased<boolean | null>;
  readonly bounds: SQL.Aliased<IdBounds | null>;
  readonly owner: SQL;
  readonly globalKey: AnyPgColumn | undefined;
}) {
  const coversTable = globalKey === undefined ? sql`` : sql`
    when ${partial} is null
      and ${bounds}[1] = (select min(${globalKey}) from ${globalKey.table})
      and ${bounds}[2] = (select max(${globalKey}) from ${globalKey.table}) then null`;
  return sql<IdBounds | null>`case
    when ${bounds} is null or not ${partial} or ${bounds}[1] = ${bounds}[2] then null${coversTable}
    when not exists (select 1 from ${orderLines}
      where ${key} between ${bounds}[1] and ${bounds}[2] and (${owner}) is not true)
    then ${bounds} end`;
}

function byScopedId(column: AnyPgColumn, { values, bounds }: {
  readonly values: readonly string[];
  readonly bounds: IdBounds | undefined;
}): SQL {
  if (bounds === undefined) return byId(column, values);
  const ids = [...new Set(values)];
  const [lower, upper] = bounds;
  // 区间只优化查找，授权仍由完整的 ID 集限定。
  return sql`${column} between ${lower} and ${upper} and ${column} in (select unnest(${sql.param(ids)}::text[]))`;
}

async function exceptionRows(db: AppDatabase, { scope, scoped }: {
  readonly scope: TodayCatalogScope;
  readonly scoped: Awaited<ReturnType<typeof scopedLineRows>>;
}) {
  if (scope.kind === 'personal') return [];
  const open = eq(exceptions.status, 'open');
  const openedBy = scope.kind === 'all' ? undefined : eq(exceptions.openedBy, scope.actorId);
  const query = db.select({
    id: exceptions.id, orderLineId: exceptions.orderLineId, batchId: exceptions.batchId,
    type: exceptions.type, note: exceptions.note, openedBy: exceptions.openedBy,
  }).from(exceptions);
  if (scope.kind !== 'inbox') return query.where(and(open, openedBy));
  if (scoped.lineRange === undefined) {
    return query.leftJoin(orderLines, eq(exceptions.orderLineId, orderLines.id))
      .where(and(open, openedBy, mineOrUnassigned(scope.actorId)));
  }
  const visible = byId(exceptions.orderLineId, scoped.lines.map((line) => line.id));
  const missing = sql`(select ${orderLines.id} from ${orderLines} where ${orderLines.id} = ${exceptions.orderLineId}) is null`;
  return query.where(and(open, openedBy, sql`(${visible} or ${missing})`));
}

const lineFields = {
  id: orderLines.id, lane: orderLines.lane, purchaseOrderId: orderLines.purchaseOrderId,
  buyerUserId: orderLines.buyerUserId, nameRaw: orderLines.nameRaw, itemCodeRaw: orderLines.itemCodeRaw,
  barcodeRaw: orderLines.barcodeRaw, cancelledAt: orderLines.cancelledAt,
};

function hasExcludedLines(scope: TodayCatalogScope) {
  const buyer = orderLines.buyerUserId;
  const upper = scope.kind === 'personal'
    ? sql`(select ${buyer} is distinct from ${scope.actorId} from ${orderLines} order by ${buyer} desc nulls first limit 1)`
    : sql`(select 1 from ${orderLines} where ${buyer} > ${scope.actorId} order by ${buyer} limit 1) is not null`;
  const excluded = sql<boolean | null>`${upper}
    or (select 1 from ${orderLines} where ${buyer} < ${scope.actorId} order by ${buyer} limit 1) is not null`;
  // 批量取消分派后，归属索引可能仍有大量旧项。
  return scope.kind === 'personal' ? excluded
    : sql<boolean | null>`case when bool_or(${buyer} is null) over () then null else ${excluded} end`;
}

async function scopedLineRows(db: AppDatabase, scope: TodayCatalogScope) {
  if (scope.kind === 'all') return { lines: await db.select(lineFields).from(orderLines) };
  const owner = scope.kind === 'personal' ? eq(orderLines.buyerUserId, scope.actorId) : mineOrUnassigned(scope.actorId);
  // 子查询沿用原表名，外层可直接用原列解码，省去逐行访问别名代理。
  const scoped = db.select({
    ...lineFields,
    partial: hasExcludedLines(scope).as('partial_scope'),
    lineKeys: idBounds(orderLines.id, 'line_keys'),
    orderKeys: idBounds(orderLines.purchaseOrderId, 'order_keys'),
  }).from(orderLines).where(owner).as(getTableName(orderLines));
  const rows = await db.select({
    line: lineFields,
    lineRange: exclusiveRange(orderLines.id, {
      bounds: scoped.lineKeys, owner, partial: scoped.partial,
      globalKey: scope.kind === 'personal' ? undefined : orderLines.id,
    }),
    orderRange: exclusiveRange(orderLines.purchaseOrderId, {
      bounds: scoped.orderKeys, owner, partial: scoped.partial,
      globalKey: scope.kind === 'personal' ? undefined : purchaseOrders.id,
    }),
  }).from(scoped);
  const bounds = rows.find(({ lineRange, orderRange }) => lineRange !== null || orderRange !== null);
  return {
    lines: rows.map(({ line }) => line),
    lineRange: bounds?.lineRange ?? undefined,
    orderRange: bounds?.orderRange ?? undefined,
  };
}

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
  const scoped = await scopedLineRows(db, scope);
  const openExceptions = await exceptionRows(db, { scope, scoped });
  const { lines: scopedLines, lineRange, orderRange } = scoped;
  const exceptionLineIds = isAll ? [] : missingIds(scopedLines, openExceptions.map((row) => row.orderLineId));
  const lines = exceptionLineIds.length === 0 ? scopedLines : scopedLines.concat(
    await db.select(lineFields).from(orderLines).where(byId(orderLines.id, exceptionLineIds)),
  );
  const scopedHeads = await db.select(batchFields).from(deliveryBatches)
    .where(isAll ? undefined : byScopedId(deliveryBatches.orderLineId, { values: scopedLines.map((row) => row.id), bounds: lineRange }));
  const exceptionBatchIds = isAll ? [] : missingIds(scopedHeads, openExceptions.map((row) => row.batchId));
  const heads = exceptionBatchIds.length === 0 ? scopedHeads : scopedHeads.concat(
    await db.select(batchFields).from(deliveryBatches).where(byId(deliveryBatches.id, exceptionBatchIds)),
  );
  // 本人登记的跨采购异常可能指向区间外的采购单。
  const orderBounds = lines.length === scopedLines.length ? orderRange : undefined;
  const orders = await db.select(orderFields).from(purchaseOrders)
    .where(isAll ? undefined : byScopedId(purchaseOrders.id, { values: lines.map((row) => row.purchaseOrderId), bounds: orderBounds }));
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
