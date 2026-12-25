import { entityId, orderLineId, type EntityId, type ImportAction, type ImportRow, type OrderLine, type OrderLineId, type OrderLineSnapshot, type PurchaseOrder } from '@sw/domain';
import type { PoMasterPayload } from '../../ports/parsed-rows.js';
import type { CommitContext, CommitResult } from './context.js';
import { StateConflictError } from '../../shared/errors.js';
import { isDateCell, isNumberCell, isPoCell, isTextCell } from './parsed-cells.js';
import { applyPoFactories, applyPoRowOwner, poFactoryRelation, type PoFactoryRelation } from './po-master-v1-relations.js';
import { loadPoMasterComparison, verifyPoMasterComparison } from '../po-master-comparison.js';
import { poMasterKeys, poMasterLegacyKey } from '../po-master-identity.js';
import { procurementSourceKey } from '../../shared/procurement-source.js';
import { commitPoComponents } from './po-master-components.js';
import { poMasterSuppliers, type PoMasterSuppliers } from './po-master-suppliers.js';

export async function commitPoMaster(ctx: CommitContext): Promise<CommitResult> {
  const repo = ctx.tx.procurement;
  const preview = await repo?.preview(ctx.batch.id);
  const suppliers = poMasterSuppliers(ctx);
  const { finishedBySource, ...result } = await commitFinishedRows({ ctx, suppliers, isProcurementWorkbook: preview != null });
  if (repo !== undefined && preview != null) await commitPoComponents({ ctx, repo, preview, finishedBySource, suppliers });
  await suppliers.saveObservations();
  await repo?.recordFile({ fileId: ctx.batch.fileId, importBatchId: ctx.batch.id });
  return result;
}

async function commitFinishedRows({ ctx, suppliers, isProcurementWorkbook }: {
  readonly ctx: CommitContext;
  readonly suppliers: PoMasterSuppliers;
  readonly isProcurementWorkbook: boolean;
}) {
  const keys = poMasterKeys(ctx, safePoPayload);
  const sources: ImportRow[] = [];
  const snapshots: OrderLineSnapshot[] = [];
  const presentLineIds: string[] = [];
  const factoryRelations: PoFactoryRelation[] = [];
  const finishedBySource = new Map<string, string>();
  const comparison = await loadPoMasterComparison(ctx, { candidateKeys: keys, isProcurementWorkbook });
  for (const row of ctx.rows) {
    const payload = commitPayload(row);
    if (!isProcurementWorkbook) observeSupplier(suppliers, payload);
    if (row.action === 'skip') {
      const lineId = await skippedLineId({ ctx, row, key: keys.get(row.id) });
      if (lineId !== null) presentLineIds.push(lineId);
      continue;
    }
    const key = keys.get(row.id);
    if (payload === null) continue;
    if (key === undefined) continue;
    const written = await writePoRow({ ctx, row, key, payload, isProcurementWorkbook, suppliers, comparison });
    if (written === null) continue;
    const { lineId, snapshotId, action } = written;
    sources.push({ ...row, action, targetId: lineId });
    snapshots.push({ id: snapshotId, orderLineId: lineId, importBatchId: ctx.batch.id, importRowId: row.id, data: { statusReported: payload.statusReported } });
    finishedBySource.set(procurementSourceKey(row), lineId);
    presentLineIds.push(lineId);
    if (isProcurementWorkbook) suppliers.observe(payload.supplierRaw.value);
    await applyPoRowOwner({ ctx, lineId, payload });
    const factory = poFactoryRelation({ lineId, payload });
    if (factory !== null) factoryRelations.push(factory);
  }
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

async function skippedLineId(input: { readonly ctx: CommitContext; readonly row: ImportRow; readonly key: string | undefined }): Promise<string | null> {
  if (input.row.targetId !== null) return input.row.targetId;
  const payload = safePoPayload(input.row);
  if (payload === null || input.key === undefined) return null;
  const existing = await existingLine({ ctx: input.ctx, row: input.row, key: input.key, poNorm: payload.po.value?.poNorm ?? null, isNewConflict: false });
  return existing?.id ?? null;
}

type WrittenPoRow = {
  readonly lineId: OrderLineId;
  readonly snapshotId: EntityId;
  readonly action: ImportAction;
};

type PoRow = {
  readonly ctx: CommitContext;
  readonly row: ImportRow;
  readonly payload: PoMasterPayload;
  readonly key: string;
  readonly suppliers: PoMasterSuppliers;
};

async function writePoRow(input: PoRow & {
  readonly isProcurementWorkbook: boolean;
  readonly comparison: Awaited<ReturnType<typeof loadPoMasterComparison>>;
}): Promise<WrittenPoRow | null> {
  const { ctx, row, payload, key, comparison } = input;
  const hasExplicitCreate = isNewConflict(ctx.batch, row.id);
  const existing = await existingLine({ ctx, row, key, poNorm: payload.po.value?.poNorm ?? null, isNewConflict: hasExplicitCreate });
  if (row.targetId !== null && existing === undefined) throw new Error(`冲突目标订单行不存在 ${row.targetId}`);
  if (!hasExplicitCreate) await verifyPoMasterComparison({ comparison, existing, payload, row });
  return applyPoRow(input, existing);
}

function applyPoRow(input: PoRow & { readonly isProcurementWorkbook: boolean }, existing: OrderLine | undefined): Promise<WrittenPoRow> | null {
  const { ctx, row, payload } = input;
  if (row.action === 'conflict' || (row.action === 'unchanged' && existing === undefined)) return null;
  if (existing !== undefined && (row.action !== 'create' || input.isProcurementWorkbook)) {
    const action = row.action === 'create' ? 'update' : row.action;
    return applyComparedRow({ ctx, action, payload, existing });
  }
  return createPoRow(input);
}

async function createPoRow(input: PoRow): Promise<WrittenPoRow> {
  const lineId = orderLineId(`${input.row.id}:line`);
  const purchaseOrderId = await purchaseOrderIdOf({ ctx: input.ctx, payload: input.payload, rowId: input.row.id, suppliers: input.suppliers });
  const line = orderLine({ id: lineId, purchaseOrderId, payload: input.payload, key: input.key, at: input.ctx.at });
  const snapshotId = entityId(`${lineId}:snap`);
  await input.ctx.tx.orderLines.insertImported({ ...line, currentSnapshotId: snapshotId });
  return { lineId, snapshotId, action: 'create' };
}

async function applyComparedRow(input: { readonly ctx: CommitContext; readonly action: ImportAction; readonly payload: PoMasterPayload; readonly existing: OrderLine }): Promise<WrittenPoRow> {
  const snapshotId = input.existing.currentSnapshotId ?? entityId(`${input.existing.id}:snap`);
  if (input.action === 'update' || input.existing.currentSnapshotId === null) {
    await input.ctx.tx.orderLines.updateImported(input.existing.id, {
      updatedAt: input.ctx.at,
      ...(input.existing.currentSnapshotId === null ? { currentSnapshotId: snapshotId } : {}),
      ...(input.action === 'update' ? {
        barcodeRaw: input.payload.barcodeRaw.value, nameRaw: input.payload.nameRaw.value, qtyOrdered: input.payload.qtyOrdered.value,
      } : {}),
    });
  }
  return { lineId: input.existing.id, snapshotId, action: input.action };
}

async function existingLine(input: { readonly ctx: CommitContext; readonly row: ImportRow; readonly key: string; readonly poNorm: string | null; readonly isNewConflict: boolean }): Promise<OrderLine | undefined> {
  if (input.row.action === 'create' && input.isNewConflict) return undefined;
  if (input.row.targetId !== null) {
    const line = await input.ctx.tx.orderLines.find(input.row.targetId);
    return line?.lane === 'finished' ? line : undefined;
  }
  return findLine({ ctx: input.ctx, keys: [input.key, poMasterLegacyKey(input.row)], poNorm: input.poNorm });
}

function isNewConflict(batch: CommitContext['batch'], rowId: string): boolean {
  const decisions = recordOf(batch.decisions);
  if (decisions === undefined || !Array.isArray(decisions.conflictResolutions)) return false;
  return decisions.conflictResolutions.some((resolution) => {
    const item = recordOf(resolution);
    return item?.rowId === rowId && item.targetOrderLineId === null;
  });
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

async function findLine({ ctx, keys, poNorm }: { readonly ctx: CommitContext; readonly keys: readonly string[]; readonly poNorm: string | null }): Promise<OrderLine | undefined> {
  const orders = poNorm === null || poNorm === ''
    ? await ctx.tx.purchaseOrders.listNoNumber('finished')
    : (await ctx.tx.purchaseOrders.listByPoNorm(poNorm)).filter((order) => order.lane === 'finished');
  let found: OrderLine | undefined;
  for (const order of orders) {
    for (const line of await ctx.tx.orderLines.listByPurchaseOrder(order.id)) {
      if (line.candidateKey === null || !keys.includes(line.candidateKey)) continue;
      if (found !== undefined) throw new StateConflictError('po_master_preview');
      found = line;
    }
  }
  return found;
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

async function purchaseOrderIdOf({ ctx, payload, rowId, suppliers }: { readonly ctx: CommitContext; readonly payload: PoMasterPayload; readonly rowId: string; readonly suppliers: PoMasterSuppliers }): Promise<EntityId> {
  const existing = await findPurchaseOrder(ctx, payload);
  if (existing !== undefined) return existing;
  const id = entityId(`${rowId}:po`);
  const supplierPartyId = await suppliers.approvedPartyId(payload.supplierRaw.value);
  await ctx.tx.purchaseOrders.save(purchaseOrder({ id, payload, supplierPartyId, at: ctx.at }));
  return id;
}

async function findPurchaseOrder(ctx: CommitContext, payload: PoMasterPayload): Promise<EntityId | undefined> {
  const poNorm = payload.po.value?.poNorm ?? null;
  if (poNorm !== null && poNorm !== '') {
    return (await ctx.tx.purchaseOrders.listByPoNorm(poNorm)).find((order) => order.lane === 'finished')?.id;
  }
  const supplier = payload.supplierRaw.value;
  const blanks = await ctx.tx.purchaseOrders.listNoNumber('finished');
  return blanks.find((order) => order.supplierRaw === supplier)?.id;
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

function orderLine(input: { readonly id: OrderLineId; readonly purchaseOrderId: EntityId; readonly payload: PoMasterPayload; readonly key: string; readonly at: string }): OrderLine {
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
    currentSnapshotId: null,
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
