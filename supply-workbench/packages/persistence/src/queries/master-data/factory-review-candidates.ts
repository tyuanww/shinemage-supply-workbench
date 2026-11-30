import { and, eq, or, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { FactoryReviewQuery } from '@sw/application';
import type { FactoryMatchKeys } from '../../../../application/src/ports/factory-link-views.js';
import type { AppDatabase } from '../../client.js';
import { orderLines, purchaseOrders } from '../../schema/orders.js';
import { activeActionableFactoryReport } from '../factory-report-actionable.js';
import { isActiveFactoryBatch } from '../factory-links/snapshot-scope.js';
import { factoryReportTables } from '../factory-links/report-tables.js';
import { matchNorm, readFactoryMatchRefs } from '../factory-links/match-refs.js';

export async function readFactoryReviewMatch(db: AppDatabase, { kind, rowId, importBatchId }: FactoryReviewQuery) {
  if (!await isActiveFactoryBatch(db, importBatchId)) return undefined;
  const table = factoryReportTables[kind];
  const [source] = await readFactoryMatchRefs(db, { kind, filter: and(eq(table.id, rowId), activeActionableFactoryReport(kind, [importBatchId])) });
  if (source === undefined) return undefined;
  const lines = await matchedOrderInputs(db, source);
  return { source, lines };
}

async function matchedOrderInputs(db: AppDatabase, keys: FactoryMatchKeys) {
  const filter = or(matchValue(purchaseOrders.poNorm, keys.poNorm), matchValue(orderLines.itemCodeRaw, keys.itemCodeNorm),
    matchValue(orderLines.barcodeRaw, keys.barcodeNorm));
  if (filter === undefined) return [];
  const rows = await db.select({
    orderLineId: orderLines.id, nameRaw: orderLines.nameRaw, poRaw: purchaseOrders.poRaw, poNorm: purchaseOrders.poNorm,
    itemCodeRaw: orderLines.itemCodeRaw, barcodeRaw: orderLines.barcodeRaw,
  }).from(orderLines).leftJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId)).where(filter)
    .orderBy(orderLines.nameRaw, orderLines.id);
  return rows.map((row) => ({
    ...row, poNorm: matchNorm(row.poNorm), itemCodeNorm: matchNorm(row.itemCodeRaw), barcodeNorm: matchNorm(row.barcodeRaw),
  }));
}

// 与 normalizeText 的 ECMAScript 空白折叠一致，保留编码内部的单个空格。
const whitespace = `[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+`;

function matchValue(column: AnyPgColumn, value: string | null) {
  return value === null ? undefined : sql`btrim(regexp_replace(normalize(${column}, NFKC), ${whitespace}, ' ', 'g')) = ${value}`;
}
