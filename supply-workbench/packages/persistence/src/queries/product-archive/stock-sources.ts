import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { linkedFactoryStockCodes, type StockRow } from '@sw/domain';
import type { ProductStockFacts } from '../../../../application/src/ports/product-queries.js';
import type { AppDatabase } from '../../client.js';
import { numberOrNull } from '../../mappers/number.js';
import { factoryStockRows } from '../../schema/factory.js';
import { codeLinks, itemCodes } from '../../schema/platform.js';
import { activeFactoryBatchIds } from '../factory-links/snapshot-scope.js';
import { stockOf } from '../follow-up/payloads.js';
import { needsNormalization } from './normalization.js';

type ReadDatabase = Pick<AppDatabase, 'select'>;
const LEFT_CODE = alias(itemCodes, 'left_code');
const RIGHT_CODE = alias(itemCodes, 'right_code');

export async function productStockSources(db: ReadDatabase, barcode: string) {
  const approvedLinks = await db.select({ leftNorm: LEFT_CODE.codeNorm, rightNorm: RIGHT_CODE.codeNorm })
    .from(codeLinks)
    .innerJoin(LEFT_CODE, eq(codeLinks.fromCodeId, LEFT_CODE.id))
    .innerJoin(RIGHT_CODE, eq(codeLinks.toCodeId, RIGHT_CODE.id))
    .where(and(eq(codeLinks.status, 'approved'), or(eq(LEFT_CODE.codeNorm, barcode), eq(RIGHT_CODE.codeNorm, barcode))));
  const codes = linkedFactoryStockCodes(barcode, approvedLinks);
  if (codes.length === 0) return { approvedLinks, stockRows: [], batchIds: [] };
  const batchIds = [...await activeFactoryBatchIds(db)];
  return { approvedLinks, stockRows: await readStockRows(db, { batchIds, codes }), batchIds };
}

async function readStockRows(db: ReadDatabase, { batchIds, codes }: { readonly batchIds: readonly string[]; readonly codes: readonly string[] }): Promise<StockRow[]> {
  if (batchIds.length === 0) return [];
  const rows = await db.select({
    codeNorm: factoryStockRows.itemCodeNorm, qty: factoryStockRows.qtyOnHand, importBatchId: factoryStockRows.importBatchId,
  }).from(factoryStockRows)
    .where(and(inArray(factoryStockRows.importBatchId, batchIds), inArray(factoryStockRows.itemCodeNorm, codes)));
  return rows.flatMap(({ codeNorm, qty, importBatchId }) =>
    codeNorm === null ? [] : [{ codeNorm, qty: numberOrNull(qty), importBatchId }]);
}

export async function stockDetailSources(db: ReadDatabase, { batchIds, stockRows }: Awaited<ReturnType<typeof productStockSources>>): Promise<ProductStockFacts['stockViews']> {
  const codes = [...new Set(stockRows.map((row) => row.codeNorm))];
  if (codes.length === 0) return [];
  const rawCode = sql`${factoryStockRows.raw} #>> '{itemCodeRaw,value}'`;
  const columnCode = factoryStockRows.itemCodeRaw;
  // 明细按原始单元格核对编码，老数据里的原始值可以与摘要使用的 item_code_norm 不同。
  const rows = await db.select().from(factoryStockRows)
    .where(and(inArray(factoryStockRows.importBatchId, batchIds), or(
      inArray(rawCode, codes), inArray(columnCode, codes), needsNormalization(rawCode), needsNormalization(columnCode),
    )));
  return rows.map(stockOf);
}
