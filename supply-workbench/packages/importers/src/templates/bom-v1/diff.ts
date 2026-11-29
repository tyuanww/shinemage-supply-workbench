import type { BomPreviewGroup, BomPreviewPart, BomPreviewQuantities, BomPreviewValues } from '../../../../application/src/ports/bom-preview.js';
import type { BomParsed, ImportExisting, ParsedRow, BomPayload } from '../../../../application/src/ports/parsed-rows.js';

type SourceRow = ParsedRow<BomPayload>;
type PartQueue = { readonly rows: BomPayload[]; next: number };

export function diffBom(parsed: BomParsed, existing: ImportExisting): BomParsed {
  const proposed = new Map<string, SourceRow[]>();
  for (const row of parsed.rows) {
    if (row.skipReason === null && row.action !== 'conflict') addToGroup(proposed, { key: row.payload.productBarcodeRaw, row });
  }
  const current = new Map<string, BomPayload[]>();
  for (const line of existing.bomKeys) {
    if (proposed.has(line.productBarcodeRaw)) addToGroup(current, { key: line.productBarcodeRaw, row: line });
  }
  const actions = new Map<SourceRow, SourceRow['action']>();
  const bomPreview: BomPreviewGroup[] = [];
  for (const [barcode, rows] of proposed) {
    const first = rows[0];
    if (first !== undefined) bomPreview.push(compareGroup({ first, rows, current: current.get(barcode) ?? [], actions }));
  }
  return {
    ...parsed,
    bomPreview,
    rows: parsed.rows.map((row) => {
      if (row.skipReason !== null) return { ...row, action: 'skip' };
      const action = actions.get(row);
      return action === undefined ? row : { ...row, action };
    }),
  };
}

function addToGroup<T>(groups: Map<string, T[]>, { key, row }: { readonly key: string; readonly row: T }): void {
  const group = groups.get(key);
  if (group === undefined) groups.set(key, [row]);
  else group.push(row);
}

function compareGroup({ first, rows, current, actions }: {
  readonly first: SourceRow;
  readonly rows: readonly SourceRow[];
  readonly current: readonly BomPayload[];
  readonly actions: Map<SourceRow, SourceRow['action']>;
}): BomPreviewGroup {
  const previousFirst = current[0];
  const quantities = previousFirst !== undefined && !sameQuantities(first.payload, previousFirst)
    ? { before: quantitiesOf(previousFirst), after: quantitiesOf(first.payload) } : null;
  const queues = new Map<string, PartQueue>();
  for (const line of current) {
    const queue = queues.get(line.partCodeRaw) ?? { rows: [], next: 0 };
    queue.rows.push(line);
    queues.set(line.partCodeRaw, queue);
  }
  const parts = rows.map((row) => comparePart(row, queues.get(row.payload.partCodeRaw)));
  const removed = [...queues.values()].flatMap(({ rows: previous, next }) =>
    previous.slice(next).map((line): BomPreviewPart =>
      ({ kind: 'removed', partCode: line.partCodeRaw, rowNo: null, before: valuesOf(line), after: null })),
  );
  const actionFor = (part: BomPreviewPart, index: number): SourceRow['action'] => {
    if (part.kind === 'added') return 'create';
    if (part.kind === 'changed' || (index === 0 && quantities !== null)) return 'update';
    return 'unchanged';
  };
  const rowActions = parts.map(actionFor);
  // 完整组仅移除子件时仍需写入，保留原有导入行 action 协议。
  if (removed.length > 0 && !rowActions.includes('update')) {
    const firstRetained = rowActions.indexOf('unchanged');
    if (firstRetained !== -1) rowActions[firstRetained] = 'update';
  }
  rows.forEach((row, index) => actions.set(row, rowActions[index] ?? null));
  return {
    barcode: first.payload.productBarcodeRaw,
    productName: first.payload.productName,
    sheetName: first.sheetName,
    quantities,
    parts: [...removed, ...parts],
  };
}

function comparePart(row: SourceRow, queue: PartQueue | undefined): BomPreviewPart {
  const after = valuesOf(row.payload);
  const partCode = row.payload.partCodeRaw;
  const previous = queue === undefined ? undefined : queue.rows[queue.next++];
  if (previous === undefined) return { kind: 'added', partCode, rowNo: row.rowNo, before: null, after };
  const before = valuesOf(previous);
  const isSame = before.productName === after.productName && before.partName === after.partName
    && before.mergedFill === after.mergedFill && sameQuantities(before, after);
  return { kind: isSame ? 'retained' : 'changed', partCode, rowNo: row.rowNo, before, after };
}

function valuesOf(row: BomPayload): BomPreviewValues {
  return { productName: row.productName, partName: row.partName, mergedFill: row.mergedFill, ...quantitiesOf(row) };
}

function quantitiesOf(row: BomPreviewQuantities): BomPreviewQuantities {
  return { reorderCount: row.reorderCount, cumulativeQty: row.cumulativeQty };
}

function sameQuantities(next: BomPreviewQuantities, previous: BomPreviewQuantities): boolean {
  return next.reorderCount === previous.reorderCount && next.cumulativeQty === previous.cumulativeQty;
}
