import { and, eq, getTableName, sql, type GetColumnData, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { TodayBadgeScope, TodayCatalogScope } from '../../../../application/src/ports/today-read-model.js';
import type { AppDatabase } from '../../client.js';
import { importBatches } from '../../schema/archive.js';
import { deliveryBatches, exceptions, orderLines, purchaseOrders } from '../../schema/orders.js';
import { parties } from '../../schema/platform.js';
import { unassignedBadgeIds, unassignedProbe, unassignedSummary, type UnassignedScope } from './unassigned.js';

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

const exceptionRefs = {
  id: exceptions.id, orderLineId: exceptions.orderLineId, batchId: exceptions.batchId, openedBy: exceptions.openedBy,
};

function openFor(scope: Pick<TodayCatalogScope, 'kind' | 'actorId'>) {
  return and(eq(exceptions.status, 'open'), scope.kind === 'all' ? undefined : eq(exceptions.openedBy, scope.actorId));
}

export function badgeExceptions(db: AppDatabase, scope: TodayBadgeScope) {
  return db.select(exceptionRefs).from(exceptions).where(openFor(scope));
}

async function exceptionRows(db: AppDatabase, { scope, scoped }: {
  readonly scope: TodayCatalogScope;
  readonly scoped: Awaited<ReturnType<typeof scopedLineRows>>;
}) {
  if (scope.kind === 'personal') return [];
  const open = openFor(scope);
  const query = db.select({ ...exceptionRefs, type: exceptions.type, note: exceptions.note }).from(exceptions);
  if (scope.kind !== 'inbox') return query.where(open);
  if (scoped.lineRange === undefined) {
    return query.leftJoin(orderLines, eq(exceptions.orderLineId, orderLines.id))
      .where(and(open, mineOrUnassigned(scope.actorId)));
  }
  const visible = byId(exceptions.orderLineId, scoped.lines.map((line) => line.id));
  const unassignedOrMissing = sql`(select ${orderLines.buyerUserId} from ${orderLines} where ${orderLines.id} = ${exceptions.orderLineId}) is null`;
  return query.where(and(open, sql`(${visible} or ${unassignedOrMissing})`));
}

const lineFields = {
  id: orderLines.id, lane: orderLines.lane, purchaseOrderId: orderLines.purchaseOrderId,
  buyerUserId: orderLines.buyerUserId, nameRaw: orderLines.nameRaw, itemCodeRaw: orderLines.itemCodeRaw,
  barcodeRaw: orderLines.barcodeRaw, cancelledAt: orderLines.cancelledAt,
};

function hasExcludedLines(scope: Pick<TodayCatalogScope, 'actorId'>, shouldIncludeUnassigned: boolean) {
  const buyer = orderLines.buyerUserId;
  const upper = !shouldIncludeUnassigned
    ? sql`(select ${buyer} is distinct from ${scope.actorId} from ${orderLines} order by ${buyer} desc nulls first limit 1)`
    : sql`(select 1 from ${orderLines} where ${buyer} > ${scope.actorId} order by ${buyer} limit 1) is not null`;
  const excluded = sql<boolean | null>`${upper}
    or (select 1 from ${orderLines} where ${buyer} < ${scope.actorId} order by ${buyer} limit 1) is not null`;
  // 批量取消分派后，归属索引可能仍有大量旧项。
  return !shouldIncludeUnassigned ? excluded
    : sql<boolean | null>`case when bool_or(${buyer} is null) over () then null else ${excluded} end`;
}

function needsUnassignedCounts(scope: LineSelection['scope']) {
  return scope.kind === 'inbox' && scope.unassigned === 'counts';
}

export type ImportRow = Pick<typeof importBatches.$inferSelect, 'id' | 'createdAt'>;

function parsedBy(actorId: string) {
  return and(eq(importBatches.createdBy, actorId), eq(importBatches.status, 'parsed'));
}

export async function importsAndUnassigned(db: AppDatabase, { actorId, shouldProbe }: {
  readonly actorId: string;
  readonly shouldProbe: boolean;
}) {
  const imports: ImportRow[] = [];
  const probe = shouldProbe ? unassignedProbe() : sql``;
  const { rows } = await db.execute<ImportRow | ({ id: null } & UnassignedScope)>(sql`
    select ${importBatches.id}, ${importBatches.createdAt} as "createdAt", null::text[] as ids, false as dense from ${importBatches}
    where ${parsedBy(actorId)}
    ${probe}
  `);
  let unassigned: UnassignedScope | undefined;
  for (const row of rows) {
    if (row.id === null) unassigned = row;
    else imports.push({ id: row.id, createdAt: row.createdAt });
  }
  return { imports, unassigned };
}

async function catalogContext(db: AppDatabase, scope: TodayCatalogScope) {
  if (scope.kind === 'personal') return { imports: [], summary: undefined };
  const { imports, unassigned } = await importsAndUnassigned(db, { actorId: scope.actorId, shouldProbe: needsUnassignedCounts(scope) });
  return { imports, summary: unassigned === undefined ? undefined : unassignedSummary(db, { actorId: scope.actorId, scope: unassigned }) };
}

type LineSelection = {
  readonly scope: TodayCatalogScope;
  readonly summary: ReturnType<typeof unassignedSummary> | undefined;
};

async function scopedLineRows(db: AppDatabase, { scope, summary }: LineSelection) {
  if (scope.kind === 'all') return { lines: await db.select(lineFields).from(orderLines), lineRange: undefined, orderRange: undefined, summarizedUnassigned: 0 };
  const { fields, scoped } = lineSelection(db, { scope, summary });
  if (summary === undefined) {
    const rows = await db.select(fields).from(scoped);
    return { ...boundedRows(rows), summarizedUnassigned: 0 };
  }
  const rows = await db.with(summary).select({ ...fields, count: summary.count }).from(scoped).rightJoin(summary, sql`true`);
  const [first] = rows;
  if (first === undefined) throw new Error('未返回未分派批次汇总');
  return { ...boundedRows(rows), summarizedUnassigned: first.count };
}

function lineSelection(db: AppDatabase, { scope, summary }: LineSelection) {
  const shouldIncludeUnassigned = scope.kind !== 'personal' && !needsUnassignedCounts(scope);
  const owner = shouldIncludeUnassigned ? mineOrUnassigned(scope.actorId) : eq(orderLines.buyerUserId, scope.actorId);
  const source = summary === undefined ? orderLines : db.select(lineFields).from(orderLines).where(owner)
    .unionAll(db.select(lineFields).from(orderLines).where(sql`
      (select ${summary.detailLineIds} is not null from ${summary})
      and ${orderLines.buyerUserId} is null
      and (${orderLines.id} in (select unnest(${summary.detailLineIds}) from ${summary})) is true`))
    .as(getTableName(orderLines));
  // 子查询沿用原表名，外层可直接用原列解码，省去逐行访问别名代理。
  const scoped = db.select({
    ...lineFields,
    partial: hasExcludedLines(scope, shouldIncludeUnassigned).as('partial_scope'),
    lineKeys: idBounds(orderLines.id, 'line_keys'),
    orderKeys: idBounds(orderLines.purchaseOrderId, 'order_keys'),
  }).from(source).where(summary === undefined ? owner : undefined).as(getTableName(orderLines));
  const fields = {
    line: lineFields,
    lineRange: exclusiveRange(orderLines.id, {
      bounds: scoped.lineKeys, owner, partial: scoped.partial,
      globalKey: shouldIncludeUnassigned ? orderLines.id : undefined,
    }),
    orderRange: exclusiveRange(orderLines.purchaseOrderId, {
      bounds: scoped.orderKeys, owner, partial: scoped.partial,
      globalKey: shouldIncludeUnassigned ? purchaseOrders.id : undefined,
    }),
  };
  return { fields, scoped };
}

function boundedRows<T>(rows: readonly { line: T | null; lineRange: IdBounds | null; orderRange: IdBounds | null }[]) {
  const lines: T[] = [];
  for (const { line } of rows) if (line !== null) lines.push(line);
  const bounds = rows.find(({ lineRange, orderRange }) => lineRange !== null || orderRange !== null);
  return {
    lines,
    lineRange: bounds?.lineRange ?? undefined,
    orderRange: bounds?.orderRange ?? undefined,
  };
}

const batchProjectionFields = {
  id: deliveryBatches.id, orderLineId: deliveryBatches.orderLineId,
  status: deliveryBatches.status, plannedQty: deliveryBatches.plannedQty, plannedUnit: deliveryBatches.plannedUnit,
  dateBuyerConfirmed: deliveryBatches.dateBuyerConfirmed,
  dateFactoryRequired: deliveryBatches.dateFactoryRequired, dateSupplierPromised: deliveryBatches.dateSupplierPromised,
};

const batchFields = {
  ...batchProjectionFields, receiverPartyId: deliveryBatches.receiverPartyId,
  seq: deliveryBatches.seq, firstConfirmedDate: deliveryBatches.firstConfirmedDate,
};

export type BatchProjectionHead = { [Key in keyof typeof batchProjectionFields]: GetColumnData<typeof batchProjectionFields[Key]> };

async function badgeBounds(db: AppDatabase, scope: TodayBadgeScope) {
  const owner = mineOrUnassigned(scope.actorId);
  const scoped = db.select({
    partial: hasExcludedLines(scope, true).as('partial_scope'),
    lineKeys: idBounds(orderLines.id, 'line_keys'),
    lineCount: sql<number>`count(*) over ()`.as('line_count'),
  }).from(orderLines).where(owner).as('badge_scope');
  const lineRange = exclusiveRange(orderLines.id, {
    bounds: scoped.lineKeys, owner, partial: scoped.partial, globalKey: orderLines.id,
  });
  // 点查按一个索引页和一个数据页估算。一行多批时只看批次表会把密集归属误判为稀疏。
  const isSparse = sql<boolean>`(${scoped.partial} is not false and ${scoped.lineCount} * 2 < (
    select min(relpages) from pg_catalog.pg_class
      where oid in (to_regclass(${getTableName(orderLines)}), to_regclass(${getTableName(deliveryBatches)}))
  )) is true`;
  const [bounds] = await db.select({ lineRange, isSparse }).from(scoped).where(sql`${scoped.lineKeys} is not null`);
  return bounds;
}

const badgeFields = {
  head: batchProjectionFields,
  ownerUserId: orderLines.buyerUserId,
  isLineCancelled: sql<boolean>`${orderLines.cancelledAt} is not null`,
};
const joinByLine = eq(orderLines.id, deliveryBatches.orderLineId);

export function sampledBadgeBatchRows(db: AppDatabase, { actorId, unassigned, limit }: {
  readonly actorId: string;
  readonly unassigned: UnassignedScope;
  readonly limit: number;
}) {
  const { ids, context } = unassignedBadgeIds(db, { scope: unassigned, actorId, limit });
  const owned = db.select(badgeFields).from(deliveryBatches).innerJoin(orderLines, joinByLine)
    .where(eq(orderLines.buyerUserId, actorId));
  return db.with(...context).select(badgeFields).from(deliveryBatches).innerJoin(orderLines, joinByLine)
    .where(sql`${deliveryBatches.id} in ${ids}`).unionAll(owned);
}

export async function badgeBatchRows(db: AppDatabase, scope: TodayBadgeScope) {
  const bounds = scope.kind === 'mine' ? await badgeBounds(db, scope) : undefined;
  if (scope.kind === 'mine' && bounds === undefined) return [];
  const lineRange = bounds?.lineRange;
  const offset = sql.placeholder('offset');
  const lines = scope.kind === 'all' ? orderLines : db.select({
    id: orderLines.id, buyerUserId: orderLines.buyerUserId, cancelledAt: orderLines.cancelledAt,
  }).from(orderLines).where(mineOrUnassigned(scope.actorId)).offset(offset).as(getTableName(orderLines));
  if (!lineRange && bounds?.isSparse) {
    // 保留关联条件，让键交错时也可以按订单行索引定位批次。
    const batches = db.select(batchProjectionFields).from(deliveryBatches)
      .where(joinByLine).offset(offset).as(getTableName(deliveryBatches));
    return db.select(badgeFields).from(lines).innerJoinLateral(batches, sql`true`).execute({ offset: 0 });
  }
  // 独占区间用 OFFSET 0 保留筛选边界，避免逐行点查。
  const batches = !lineRange ? deliveryBatches : db.select(batchProjectionFields).from(deliveryBatches)
    .where(sql`${deliveryBatches.orderLineId} between ${lineRange[0]} and ${lineRange[1]}`)
    .offset(offset).as(getTableName(deliveryBatches));
  return db.select(badgeFields).from(batches)
    .innerJoin(lines, joinByLine)
    .execute({ offset: 0 });
}

const orderFields = {
  id: purchaseOrders.id, poRaw: purchaseOrders.poRaw, poFormat: purchaseOrders.poFormat,
  supplierPartyId: purchaseOrders.supplierPartyId,
};

async function selectRows<Fields extends Record<string, AnyPgColumn> & { id: AnyPgColumn }>(
  db: AppDatabase, { fields, where }: { fields: Fields; where: SQL | undefined },
) {
  const columns = Object.entries(fields).map(([key, column]) => sql`${column} as ${sql.identifier(key)}`);
  const filter = where === undefined ? sql`` : sql`where ${where}`;
  const result = await db.execute<{ [K in keyof Fields]: GetColumnData<Fields[K]> }>(
    sql`select ${sql.join(columns, sql`, `)} from ${fields.id.table} ${filter}`,
  );
  return result.rows;
}

export type CatalogRows = Awaited<ReturnType<typeof catalogScope>>;

export async function catalogScope(db: AppDatabase, scope: TodayCatalogScope) {
  const isAll = scope.kind === 'all';
  const { imports, summary } = await catalogContext(db, scope);
  const scoped = await scopedLineRows(db, { scope, summary });
  const openExceptions = await exceptionRows(db, { scope, scoped });
  const { lines: scopedLines, lineRange, orderRange } = scoped;
  const exceptionLineIds = isAll ? [] : missingIds(scopedLines, openExceptions.map((row) => row.orderLineId));
  const lines = exceptionLineIds.length === 0 ? scopedLines : scopedLines.concat(
    await db.select(lineFields).from(orderLines).where(byId(orderLines.id, exceptionLineIds)),
  );
  const scopedHeads = await selectRows(db, {
    fields: batchFields,
    where: isAll ? undefined : byScopedId(deliveryBatches.orderLineId, { values: scopedLines.map((row) => row.id), bounds: lineRange }),
  });
  const exceptionBatchIds = isAll ? [] : missingIds(scopedHeads, openExceptions.map((row) => row.batchId));
  const heads = exceptionBatchIds.length === 0 ? scopedHeads : scopedHeads.concat(
    await selectRows(db, { fields: batchFields, where: byId(deliveryBatches.id, exceptionBatchIds) }),
  );
  // 本人登记的跨采购异常可能指向区间外的采购单。
  const orderBounds = lines.length === scopedLines.length ? orderRange : undefined;
  const orders = await selectRows(db, {
    fields: orderFields,
    where: isAll ? undefined : byScopedId(purchaseOrders.id, { values: lines.map((row) => row.purchaseOrderId), bounds: orderBounds }),
  });
  const names = await db.select({ id: parties.id, displayName: parties.displayName }).from(parties)
    .where(isAll ? undefined : byId(parties.id, [
      ...heads.map((head) => head.receiverPartyId), ...orders.map((order) => order.supplierPartyId),
    ]));
  return { lines, heads, orders, names, openExceptions, imports, summarizedUnassigned: scoped.summarizedUnassigned };
}

function missingIds(rows: readonly { readonly id: string }[], references: readonly (string | null)[]): string[] {
  if (references.length === 0) return [];
  const present = new Set(rows.map(({ id }) => id));
  return references.filter((id): id is string => id !== null && !present.has(id));
}
