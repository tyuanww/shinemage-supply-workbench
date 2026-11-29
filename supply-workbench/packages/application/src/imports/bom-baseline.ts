import type { BomSnapshotLine } from '../ports/bom-line-repository.js';
import { sha256Hex } from './sha256.js';

export function bomBaseline(lines: readonly BomSnapshotLine[]): Promise<string> {
  const values = [...lines].sort((left, right) =>
    left.productBarcodeRaw.localeCompare(right.productBarcodeRaw, 'en') || left.rowNo - right.rowNo
    || left.partCodeRaw.localeCompare(right.partCodeRaw, 'en'),
  ).map((line) => [
    line.productBarcodeRaw, line.productName, line.partCodeRaw, line.partName,
    line.reorderCount, line.cumulativeQty, line.mergedFill, line.importBatchId, line.rowNo,
    // Older previews can still be used when the group has no assignments to remove.
    ...(line.ownerName === null ? [] : [line.ownerName]),
  ]);
  return sha256Hex(new TextEncoder().encode(JSON.stringify(values)));
}

export function storedBomBaseline(fileMeta: unknown): string | undefined {
  if (typeof fileMeta !== 'object' || fileMeta === null || !('bomBaseline' in fileMeta)) return undefined;
  return typeof fileMeta.bomBaseline === 'string' ? fileMeta.bomBaseline : undefined;
}
