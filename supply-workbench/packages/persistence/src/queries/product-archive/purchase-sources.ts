import { eq, inArray, or, sql } from 'drizzle-orm';
import {
  LINE_ORIGINS, LINE_STAGES, PO_FORMATS, barcodeBase, comparableBarcode, matchChannel, projectLatestImportPresence,
  type ChannelProduct, type PurchaseScope,
} from '@sw/domain';
import type { ProductPurchaseFacts } from '../../../../application/src/ports/product-queries.js';
import type { AppDatabase } from '../../client.js';
import { numberOrNull } from '../../mappers/number.js';
import { instant } from '../../mappers/time.js';
import { factoryInTransitRows } from '../../schema/factory.js';
import { orderLineSnapshots, orderLines, purchaseOrders } from '../../schema/orders.js';
import { oneOf } from '../follow-up/guards.js';
import { transitOf } from '../follow-up/payloads.js';
import { needsNormalization } from './normalization.js';

type ReadDatabase = Pick<AppDatabase, 'select' | 'selectDistinct'>;
type PurchaseSelection = { readonly db: ReadDatabase; readonly product: ChannelProduct; readonly scope: PurchaseScope };
const STATUS_CELL = sql<unknown>`${orderLineSnapshots.data}->'statusReported'`;
const PURCHASE_ORDER_HEADER = {
  // Drizzle 用首列判断左连接的嵌套对象是否存在，因此先选非空列。
  poFormat: purchaseOrders.poFormat,
  poRaw: purchaseOrders.poRaw,
  supplierPartyId: purchaseOrders.supplierPartyId,
  supplierRaw: purchaseOrders.supplierRaw,
};
type PurchaseOrderHeader = Pick<typeof purchaseOrders.$inferSelect, keyof typeof PURCHASE_ORDER_HEADER>;

export async function overviewPurchaseSources(selection: PurchaseSelection) {
  const { db } = selection;
  const barcodes = await matchingBarcodes(selection, orderLines);
  if (barcodes.length === 0) return [];
  const rows = await db.select({ barcodeRaw: orderLines.barcodeRaw, stage: orderLines.stage, status: STATUS_CELL })
    .from(orderLines)
    .leftJoin(orderLineSnapshots, eq(orderLines.currentSnapshotId, orderLineSnapshots.id))
    .where(inArray(orderLines.barcodeRaw, barcodes));
  return rows.flatMap((row) => row.barcodeRaw === null ? [] : [{
    barcodeRaw: row.barcodeRaw, stage: oneOf(LINE_STAGES, row.stage), reportedStatus: statusOf(row.status),
  }]);
}

export async function purchaseSources(selection: PurchaseSelection): Promise<ProductPurchaseFacts['purchaseRows']> {
  const { db } = selection;
  const barcodes = await matchingBarcodes(selection, orderLines);
  if (barcodes.length === 0) return [];
  const rows = await db.select({ line: orderLines, order: PURCHASE_ORDER_HEADER, status: STATUS_CELL })
    .from(orderLines)
    .leftJoin(orderLineSnapshots, eq(orderLines.currentSnapshotId, orderLineSnapshots.id))
    .leftJoin(purchaseOrders, eq(orderLines.purchaseOrderId, purchaseOrders.id))
    .where(inArray(orderLines.barcodeRaw, barcodes));
  return rows.flatMap(({ line, order, status }) => {
    if (line.barcodeRaw === null) return [];
    const view = orderLineOf(line, order);
    return [{ barcodeRaw: line.barcodeRaw, reportedStatus: statusOf(status), stage: view.stage, orderLine: view }];
  });
}

export async function transitSources(selection: PurchaseSelection): Promise<ProductPurchaseFacts['inTransitRows']> {
  const { db } = selection;
  const barcodes = await matchingBarcodes(selection, factoryInTransitRows);
  if (barcodes.length === 0) return [];
  const rows = await db.select().from(factoryInTransitRows).where(inArray(factoryInTransitRows.barcodeRaw, barcodes));
  return rows.flatMap((row) => row.barcodeRaw === null ? [] : [{ barcodeRaw: row.barcodeRaw, row: transitOf(row) }]);
}

async function matchingBarcodes({ db, product, scope }: PurchaseSelection, table: typeof orderLines | typeof factoryInTransitRows): Promise<string[]> {
  const barcode = comparableBarcode(product.barcodeRaw);
  if (barcode === '') return [];
  const { barcodeRaw } = table;
  const target = scope === 'exact' ? barcode : barcodeBase(barcode);
  const channelVariants = scope === 'exact' ? undefined : sql`starts_with(${barcodeRaw}, ${target + '-'})`;
  // PGlite 解码普通文本时会丢掉开头的 BOM。JSON 字符串保留二次精确查询所需的条码原文。
  const candidates = await db.selectDistinct({ barcodeRaw: sql<unknown>`to_jsonb(${barcodeRaw})` }).from(table)
    .where(or(eq(barcodeRaw, target), channelVariants, needsNormalization(barcodeRaw)));
  return candidates.flatMap(({ barcodeRaw }) =>
    typeof barcodeRaw === 'string' && matchChannel({ lineBarcode: barcodeRaw, product, scope }) !== null ? [barcodeRaw] : []);
}

function orderLineOf(line: typeof orderLines.$inferSelect, order: PurchaseOrderHeader | null) {
  const presence = projectLatestImportPresence({ latestImportPresence: line.latestImportPresence, missingInLatestImport: line.missingInLatestImport, origin: line.origin });
  return {
    id: line.id,
    lane: 'finished' as const,
    po: { id: line.purchaseOrderId, poRaw: order?.poRaw ?? null, poFormat: oneOf(PO_FORMATS, order?.poFormat ?? 'OTHER') },
    nameRaw: line.nameRaw,
    itemCodeRaw: line.itemCodeRaw,
    barcodeRaw: line.barcodeRaw,
    supplier: { id: order?.supplierPartyId ?? null, displayName: null, rawName: order?.supplierRaw ?? null },
    receiver: line.receiverPartyId === null ? null : { id: line.receiverPartyId, displayName: null },
    qtyOrdered: numberOrNull(line.qtyOrdered),
    receivedQty: null,
    factoryDeliveredQty: { value: null, missingReason: 'no_source' as const, provenance: { kind: 'system' as const, rule: 'factoryDeliveredQty', at: instant(line.updatedAt) } },
    stage: oneOf(LINE_STAGES, line.stage),
    nextDue: null,
    daysInStage: 0,
    buyer: null,
    statusReported: null,
    missingInLatestImport: presence.missingInLatestImport,
    openExceptionCount: 0,
    origin: oneOf(LINE_ORIGINS, line.origin),
  };
}

function statusOf(cell: unknown): string {
  if (typeof cell !== 'object' || cell === null || !('value' in cell) || typeof cell.value !== 'string') return '';
  return cell.value;
}
