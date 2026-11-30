import { sql, type SQL } from 'drizzle-orm';
import { normalizeText, type FactoryReportKind } from '@sw/domain';
import type { FactoryRowMatchRef } from '../../../../application/src/ports/factory-link-views.js';
import type { AppDatabase } from '../../client.js';
import {
  factoryInTransitRows, factoryPackagingComboRows, factoryScheduleCells, factoryShipmentRows, factoryStockRows,
} from '../../schema/factory.js';
import { factoryReportTables } from './report-tables.js';

const empty = sql<null>`null::text`;
const matchFields = {
  in_transit: { poNorm: factoryInTransitRows.poNorm, poRaw: factoryInTransitRows.poRaw, barcodeRaw: factoryInTransitRows.barcodeRaw },
  shipment: { poNorm: factoryShipmentRows.poNorm, poRaw: factoryShipmentRows.poRaw, barcodeRaw: empty },
  stock: { poNorm: factoryStockRows.poRaw, poRaw: factoryStockRows.poRaw, barcodeRaw: empty },
  schedule: { poNorm: factoryScheduleCells.poRaw, poRaw: factoryScheduleCells.poRaw, barcodeRaw: empty },
  packaging_combo: { poNorm: factoryPackagingComboRows.poRaw, poRaw: factoryPackagingComboRows.poRaw, barcodeRaw: empty },
  demand: { poNorm: empty, poRaw: empty, barcodeRaw: empty },
  customer_supplied: { poNorm: empty, poRaw: empty, barcodeRaw: empty },
};

export async function readFactoryMatchRefs(db: AppDatabase, { kind, filter }: {
  readonly kind: FactoryReportKind;
  readonly filter?: SQL | undefined;
}): Promise<readonly FactoryRowMatchRef[]> {
  const table = factoryReportTables[kind];
  const rows = await db.select({
    rowId: table.id, factoryPartyId: table.factoryPartyId, itemCodeRaw: table.itemCodeRaw,
    linkStatus: table.linkStatus, linkReason: table.linkReason, linkedOrderLineId: table.linkedOrderLineId,
    ...matchFields[kind],
  }).from(table).where(filter);
  return rows.map((row) => ({
    ...row, kind, poNorm: matchNorm(row.poNorm), itemCodeNorm: matchNorm(row.itemCodeRaw), barcodeNorm: matchNorm(row.barcodeRaw),
  }));
}

export function matchNorm(value: string | null): string | null {
  const normalized = value === null ? '' : normalizeText(value);
  return normalized === '' ? null : normalized;
}
