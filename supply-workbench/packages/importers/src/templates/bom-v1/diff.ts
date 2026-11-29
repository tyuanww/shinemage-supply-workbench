import type { BomParsed, ImportExisting, ParsedRow, BomPayload } from '../../../../application/src/ports/parsed-rows.js';

type ExistingPart = { readonly rows: BomPayload[]; next: number };
type ExistingGroup = { readonly first: BomPayload; readonly parts: Map<string, ExistingPart>; comparedFirst: boolean };

export function diffBom(parsed: BomParsed, existing: ImportExisting): BomParsed {
  const groups = new Map<string, ExistingGroup>();
  for (const row of existing.bomKeys) {
    const group = groups.get(row.productBarcodeRaw) ?? { first: row, parts: new Map<string, ExistingPart>(), comparedFirst: false };
    const part = group.parts.get(row.partCodeRaw) ?? { rows: [], next: 0 };
    part.rows.push(row);
    group.parts.set(row.partCodeRaw, part);
    groups.set(row.productBarcodeRaw, group);
  }
  const rows = parsed.rows.map((row) => mark(row, groups));
  return { ...parsed, rows: markRemovedParts(rows, groups) };
}

function markRemovedParts(rows: readonly ParsedRow<BomPayload>[], groups: ReadonlyMap<string, ExistingGroup>): readonly ParsedRow<BomPayload>[] {
  const updated = new Set(rows.filter((row) => row.action === 'update').map((row) => row.payload.productBarcodeRaw));
  const removedFrom = new Set<string>();
  for (const [barcode, group] of groups) {
    if (group.comparedFirst && !updated.has(barcode) && [...group.parts.values()].some((part) => part.next < part.rows.length)) {
      removedFrom.add(barcode);
    }
  }
  return rows.map((row) => row.action === 'unchanged' && removedFrom.delete(row.payload.productBarcodeRaw) ? { ...row, action: 'update' } : row);
}

function mark(row: ParsedRow<BomPayload>, groups: ReadonlyMap<string, ExistingGroup>): ParsedRow<BomPayload> {
  if (row.skipReason !== null) return { ...row, action: 'skip' };
  const group = groups.get(row.payload.productBarcodeRaw);
  if (group === undefined) return { ...row, action: 'create' };
  const hasHeaderChanged = !group.comparedFirst && !sameQuantities(row.payload, group.first);
  group.comparedFirst = true;
  const part = group.parts.get(row.payload.partCodeRaw);
  const previous = part === undefined ? undefined : part.rows[part.next++];
  if (previous === undefined) return { ...row, action: 'create' };
  return { ...row, action: hasHeaderChanged || !sameContent(row.payload, previous) ? 'update' : 'unchanged' };
}

function sameContent(next: BomPayload, previous: BomPayload): boolean {
  return next.productName === previous.productName && next.partName === previous.partName
    && next.mergedFill === previous.mergedFill && sameQuantities(next, previous);
}

function sameQuantities(next: BomPayload, previous: BomPayload): boolean {
  return next.reorderCount === previous.reorderCount && next.cumulativeQty === previous.cumulativeQty;
}
