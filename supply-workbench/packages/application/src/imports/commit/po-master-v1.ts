import { entityId, orderLineId, type EntityId, type ImportAction, type ImportRow, type OrderLine, type OrderLineId, type OrderLineSnapshot, type PurchaseOrder } from '@sw/domain';
import { PoMasterWrites } from './po-master-writes.js';
import type { PoMasterPayload } from '../../ports/parsed-rows.js';
import type { CommitContext, CommitResult } from './context.js';
import { loadPoMasterLookup, type PoMasterLookup } from './po-master-lookup.js';
import { isDateCell, isNumberCell, isPoCell, isTextCell } from './parsed-cells.js';
import { applyPoFactories, applyPoOwner, poFactoryRelation, poRowOwner, type PoFactoryRelation } from './po-master-v1-relations.js';
import { loadPoMasterComparison, verifyPoMasterComparison } from '../po-master-comparison.js';
import { poMasterKeys, poMasterLegacyKey } from '../po-master-identity.js';
import { procurementSourceKey } from '../../shared/procurement-source.js';
import { commitPoComponents } from './po-master-components.js';
import { PoMasterSuppliers } from './po-master-suppliers.js';

export async function commitPoMaster(ctx: CommitContext): Promise<CommitResult> {
  const repo = ctx.tx.procurement;
  const preview = await repo?.preview(ctx.batch.id);
  const suppliers = new PoMasterSuppliers(ctx);
  const { finishedBySource, ...result } = await commitFinishedRows({ ctx, suppliers, isProcurementWorkbook: preview != null });
  if (repo !== undefined && preview != null) await commitPoComponents({ ctx, repo, preview, finishedBySource, suppliers });
  await suppliers.saveObservations();
  await repo?.recordFile({ fileId: ctx.batch.fileId, importBatchId: ctx.batch.id });
  return result;
}

type PoWorkbook = {
  readonly ctx: CommitContext;
  readonly suppliers: PoMasterSuppliers;
  readonly isProcurementWorkbook: boolean;
};

async function preparePoRows({ ctx, isProcurementWorkbook }: PoWorkbook) {
  const keys = poMasterKeys(ctx, safePoPayload);
  const lookup = await loadPoMasterLookup(ctx, { keys, readPayload: safePoPayload });
  const comparison = await loadPoMasterComparison(ctx, { candidateKeys: keys, isProcurementWorkbook });
  return { keys, lookup, comparison, explicitCreates: explicitCreateIds(ctx.batch) };
}

async function commitFinishedRows(workbook: PoWorkbook) {
  const { ctx, suppliers, isProcurementWorkbook } = workbook;
  const { keys, lookup, comparison, explicitCreates } = await preparePoRows(workbook);
  const rows = ctx.rows.map((row) => ({ row, payload: commitPayload(row) }));
  await suppliers.preload(rows.map(({ row, payload }) =>
    isProcurementWorkbook && row.action === 'skip' ? null : payload?.supplierRaw.value ?? null));
  const writes = new PoMasterWrites(ctx.tx);
  const sources: ImportRow[] = [];
  const snapshots: OrderLineSnapshot[] = [];
  const presentLineIds: string[] = [];
  const factoryRelations: PoFactoryRelation[] = [];
  const finishedBySource = new Map<string, string>();
  for (const { row, payload } of rows) {
    const key = keys.get(row.id);
    if (!isProcurementWorkbook) observeSupplier(suppliers, payload);
    if (row.action === 'skip') {
      const lineId = skippedLineId({ lookup, row, key, payload });
      if (lineId !== null) presentLineIds.push(lineId);
      continue;
    }
    if (payload === null || key === undefined) continue;
    const written = await writePoRow({ ...workbook, row, key, payload, comparison, lookup, writes, hasExplicitCreate: explicitCreates.has(row.id) });
    if (written === null) continue;
    const { lineId, snapshotId, action } = written;
    sources.push({ ...row, action, targetId: lineId });
    snapshots.push({ id: snapshotId, orderLineId: lineId, importBatchId: ctx.batch.id, importRowId: row.id, data: { statusReported: payload.statusReported } });
    finishedBySource.set(procurementSourceKey(row), lineId);
    presentLineIds.push(lineId);
    if (isProcurementWorkbook) suppliers.observe(payload.supplierRaw.value);
    const factory = poFactoryRelation({ lineId, payload });
    if (factory !== null) factoryRelations.push(factory);
  }
  await writes.flush();
  await ctx.tx.orderLines.saveSnapshots(snapshots);
  await ctx.tx.imports.saveRows(sources);
  await applyPoFactories(ctx, factoryRelations);
  return { affectedLineIds: snapshots.map((snapshot) => snapshot.orderLineId), presentLineIds, finishedBySource };
}

function observeSupplier(suppliers: PoMasterSuppliers, payload: PoMasterPayload | null) {
  if (payload !== null) suppliers.observe(payload.supplierRaw.value);
}

function commitPayload(row: ImportRow) {
  return row.action === 'skip' ? safePoPayload(row) : poPayload(row);
}

function skippedLineId({ lookup, row, key, payload }: {
  readonly lookup: PoMasterLookup;
  readonly row: ImportRow;
  readonly key: string | undefined;
  readonly payload: PoMasterPayload | null;
}): string | null {
  if (row.targetId !== null) return row.targetId;
  if (payload === null || key === undefined) return null;
  return lookup.findLine(payload.po.value?.poNorm ?? null, [key, poMasterLegacyKey(row)])?.id ?? null;
}

type WrittenPoRow = {
  readonly lineId: OrderLineId;
  readonly snapshotId: EntityId;
  readonly action: ImportAction;
};

type PoRow = PoWorkbook & {
  readonly writes: PoMasterWrites;
  readonly lookup: PoMasterLookup;
  readonly row: ImportRow;
  readonly payload: PoMasterPayload;
  readonly key: string;
};

async function writePoRow(input: PoRow & {
  readonly hasExplicitCreate: boolean;
  readonly comparison: Awaited<ReturnType<typeof loadPoMasterComparison>>;
}): Promise<WrittenPoRow | null> {
  const { row, payload, comparison, hasExplicitCreate } = input;
  const existing = await existingLine(input);
  if (row.targetId !== null && existing === undefined) throw new Error(`冲突目标订单行不存在 ${row.targetId}`);
  if (!hasExplicitCreate) await verifyPoMasterComparison({ comparison, existing, payload, row });
  const written = await applyPoRow(input, existing);
  if (written === null) return null;
  const owner = poRowOwner(payload);
  if (owner !== null) {
    await input.writes.flush();
    await applyPoOwner({ ctx: input.ctx, lineId: written.lineId, name: owner });
  }
  return written;
}

async function applyPoRow(input: PoRow, existing: OrderLine | undefined): Promise<WrittenPoRow | null> {
  const { row } = input;
  if (row.action === 'conflict' || (row.action === 'unchanged' && existing === undefined)) return null;
  if (existing !== undefined && (row.action !== 'create' || input.isProcurementWorkbook)) {
    const action = row.action === 'create' ? 'update' : row.action;
    return applyComparedRow({ ...input, action, existing });
  }
  return createPoRow(input);
}

async function createPoRow(input: PoRow): Promise<WrittenPoRow> {
  const lineId = orderLineId(`${input.row.id}:line`);
  const purchaseOrderId = await purchaseOrderIdOf(input);
  const snapshotId = entityId(`${lineId}:snap`);
  const line = orderLine({ id: lineId, purchaseOrderId, payload: input.payload, key: input.key, at: input.ctx.at, snapshotId });
  await input.writes.addLine(line);
  input.lookup.rememberLine(line, input.payload.po.value?.poNorm ?? null);
  return { lineId, snapshotId, action: 'create' };
}

function applyComparedRow({ ctx, lookup, action, payload, existing, writes }: PoRow & { readonly action: ImportAction; readonly existing: OrderLine }): WrittenPoRow {
  const snapshotId = existing.currentSnapshotId ?? entityId(`${existing.id}:snap`);
  if (action === 'update' || existing.currentSnapshotId === null) {
    const patch = {
      updatedAt: ctx.at,
      ...(existing.currentSnapshotId === null ? { currentSnapshotId: snapshotId } : {}),
      ...(action === 'update' ? { barcodeRaw: payload.barcodeRaw.value, nameRaw: payload.nameRaw.value, qtyOrdered: payload.qtyOrdered.value } : {}),
    };
    writes.update({ id: existing.id, patch });
    lookup.rememberLine({ ...existing, ...patch });
  }
  return { lineId: existing.id, snapshotId, action };
}

async function existingLine({ ctx, row, payload, key, lookup, hasExplicitCreate, writes }: PoRow & { readonly hasExplicitCreate: boolean }): Promise<OrderLine | undefined> {
  if (row.action === 'create' && hasExplicitCreate) return undefined;
  if (row.targetId !== null) {
    await writes.flush();
    const line = await ctx.tx.orderLines.find(row.targetId);
    return line?.lane === 'finished' ? line : undefined;
  }
  return lookup.findLine(payload.po.value?.poNorm ?? null, [key, poMasterLegacyKey(row)]);
}

function explicitCreateIds(batch: CommitContext['batch']): ReadonlySet<string> {
  const ids = new Set<string>();
  const decisions = batch.decisions;
  if (!isRecord(decisions) || !Array.isArray(decisions.conflictResolutions)) return ids;
  for (const item of decisions.conflictResolutions) {
    if (isRecord(item) && typeof item.rowId === 'string' && item.targetOrderLineId === null) ids.add(item.rowId);
  }
  return ids;
}

function poPayload(row: ImportRow): PoMasterPayload | null {
  if (!hasPoIdentity(row.parsed)) return null;
  if (!isPoPayload(row.parsed)) throw new Error('采购订单行无法读取');
  return row.parsed;
}

function safePoPayload(row: ImportRow): PoMasterPayload | null {
  try {
    return poPayload(row);
  } catch {
    return null;
  }
}

function hasPoIdentity(value: unknown): boolean {
  return isRecord(value) && 'po' in value && 'barcodeRaw' in value && 'nameRaw' in value;
}

function isPoPayload(value: unknown): value is PoMasterPayload {
  if (!isRecord(value)) return false;
  return textsOf(value) && numbersOf(value) && datesOf(value) && isPoCell(value.po);
}

function textsOf(value: Record<string, unknown>): boolean {
  return isTextCell(value.oaDemandRef) && isTextCell(value.supplierRaw) && isTextCell(value.nameRaw) && isTextCell(value.barcodeRaw) && isTextCell(value.statusReported);
}

function numbersOf(value: Record<string, unknown>): boolean {
  return isNumberCell(value.qtyOrdered) && isNumberCell(value.plannedDurationDays) && isNumberCell(value.actualDurationDays) && isNumberCell(value.factoryStockReported) && restNumbers(value);
}

function restNumbers(value: Record<string, unknown>): boolean {
  return isNumberCell(value.shippedQtyReported) && isNumberCell(value.qtyDiffReported);
}

function datesOf(value: Record<string, unknown>): boolean {
  return isDateCell(value.oaSubmittedOn) && isDateCell(value.oaRequiredOn) && isDateCell(value.actualStartOn) && isDateCell(value.firstDeliveryOn) && isDateCell(value.actualEndOn);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function purchaseOrderIdOf({ ctx, payload, row, suppliers, lookup, writes }: PoRow): Promise<EntityId> {
  if (lookup.needsBlankLookup(payload)) await writes.flushCreates();
  const existing = await lookup.orderId(payload);
  if (existing !== undefined) return existing;
  const id = entityId(`${row.id}:po`);
  const supplierPartyId = suppliers.approvedPartyId(payload.supplierRaw.value);
  const order = purchaseOrder({ id, payload, supplierPartyId, at: ctx.at });
  writes.addOrder(order);
  lookup.rememberOrder(payload, id);
  return id;
}

function purchaseOrder(input: { readonly id: EntityId; readonly payload: PoMasterPayload; readonly supplierPartyId: EntityId | null; readonly at: string }): PurchaseOrder {
  return {
    id: input.id,
    createdAt: input.at,
    updatedAt: input.at,
    ...numberOf(input.payload),
    supplierPartyId: input.supplierPartyId,
    supplierRaw: input.payload.supplierRaw.value,
    lane: 'finished',
    oaDemandRef: input.payload.oaDemandRef.value,
  };
}

function numberOf(payload: PoMasterPayload): Pick<PurchaseOrder, 'poRaw' | 'poNorm' | 'poFormat' | 'relatedPoRaws'> {
  const po = payload.po.value;
  const relatedPoRaws = po?.relatedPoRaws ?? [];
  if (po?.poNorm === undefined || po.poNorm === null || po.poNorm === '') {
    return { poRaw: null, poNorm: null, poFormat: 'NONE', relatedPoRaws };
  }
  return { poRaw: po.poRaw, poNorm: po.poNorm, poFormat: po.poFormat, relatedPoRaws };
}

function orderLine(input: { readonly snapshotId: EntityId; readonly id: OrderLineId; readonly purchaseOrderId: EntityId; readonly payload: PoMasterPayload; readonly key: string; readonly at: string }): OrderLine {
  return {
    id: input.id,
    createdAt: input.at,
    updatedAt: input.at,
    purchaseOrderId: input.purchaseOrderId,
    lane: 'finished',
    itemId: null,
    itemCodeRaw: null,
    barcodeRaw: input.payload.barcodeRaw.value,
    nameRaw: input.payload.nameRaw.value,
    qtyOrdered: input.payload.qtyOrdered.value,
    unit: null,
    buyerUserId: null,
    receiverPartyId: null,
    origin: 'import_po_master',
    currentSnapshotId: input.snapshotId,
    candidateKey: input.key,
    missingInLatestImport: false,
    cancelledAt: null,
    cancelReason: null,
    stage: 'no_batch',
    stageChangedAt: input.at,
    nextDueBatchId: null,
    nextDueDate: null,
  };
}
