import type { BomLine, ImportRow } from '@sw/domain';
import { StateConflictError } from '../../shared/errors.js';
import { bomBaseline, storedBomBaseline } from '../bom-baseline.js';
import type { CommitContext, CommitResult } from './context.js';

export async function commitBom(ctx: CommitContext): Promise<CommitResult> {
  const grouped = new Map<string, { readonly lines: BomLine[]; hasChanges: boolean }>();
  for (const row of [...ctx.rows].sort((left, right) => left.rowNo - right.rowNo)) {
    const line = bomLine(ctx, row);
    if (line === null) continue;
    const group = grouped.get(line.productBarcodeRaw) ?? { lines: [], hasChanges: false };
    group.lines.push(line);
    group.hasChanges ||= row.action !== 'unchanged';
    grouped.set(line.productBarcodeRaw, group);
  }
  const barcodes = [...grouped.keys()].sort();
  const expected = storedBomBaseline(ctx.batch.fileMeta);
  if (expected === undefined) throw new StateConflictError('BOM_PREVIEW_REQUIRED');
  const current = await ctx.tx.bomLines.listCurrentParts(barcodes, { lock: true });
  if (await bomBaseline(current) !== expected) throw new StateConflictError('BOM_PREVIEW_CHANGED');
  for (const barcode of barcodes) {
    const group = grouped.get(barcode);
    if (group?.hasChanges) await ctx.tx.bomLines.replace(barcode, group.lines);
  }
  return { affectedLineIds: [], presentLineIds: [] };
}

function bomLine(ctx: CommitContext, row: ImportRow): BomLine | null {
  if (row.action === 'skip' || !isBom(row.parsed)) return null;
  return {
    productBarcodeRaw: row.parsed.productBarcodeRaw,
    productName: row.parsed.productName,
    reorderCount: row.parsed.reorderCount,
    cumulativeQty: row.parsed.cumulativeQty,
    partCodeRaw: row.parsed.partCodeRaw,
    partName: row.parsed.partName,
    importBatchId: ctx.batch.id,
    rowNo: row.rowNo,
    mergedFill: row.parsed.mergedFill,
  };
}

function isBom(value: unknown): value is Omit<BomLine, 'importBatchId' | 'rowNo'> {
  if (!isRecord(value) || typeof value.mergedFill !== 'boolean') return false;
  return isText(value, 'productBarcodeRaw') && isText(value, 'productName') && isText(value, 'partCodeRaw') && isText(value, 'partName') && isNumberOrNull(value, 'reorderCount') && isNumberOrNull(value, 'cumulativeQty');
}

function isText(value: Record<string, unknown>, key: string): boolean {
  return typeof value[key] === 'string';
}

function isNumberOrNull(value: Record<string, unknown>, key: string): boolean {
  return value[key] === null || typeof value[key] === 'number';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
