import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { loadPoMasterLookup } from '../../packages/application/src/imports/commit/po-master-lookup.js';
import type { CommitContext } from '../../packages/application/src/imports/commit/context.js';
import { commitPoMaster } from '../../packages/application/src/imports/commit/po-master-v1.js';
import type { PoMasterPayload } from '../../packages/application/src/ports/parsed-rows.js';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';
import { entityId, type ImportRow, type PurchaseOrder } from '../../packages/domain/src/index.js';
import { createDb, importBatchRepository, migrate } from '../../packages/persistence/src/index.js';
import { orderLineRepository } from '../../packages/persistence/src/repositories/order-lines.js';
import { procurementRepository } from '../../packages/persistence/src/repositories/procurement.js';
import { purchaseOrderRepository } from '../../packages/persistence/src/repositories/purchase-orders.js';
import { aPurchaseOrder, anActor, anOrderLine, createMemory } from '../../packages/testkit/src/index.js';

const at = '2026-10-12T00:00:00.000Z';
const poNumber = 'PO202610120001';
const otherNumber = 'PO202610120002';
const sheetName = '采购订单总表';
let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it.each([otherNumber, null])('确认创建第二行时复用期间手工新增的采购单（单号=%s）', async (poNorm) => {
  const { stores } = createMemory();
  const supplier = '另一家';
  const manualOrder = poNorm === null ? noNumber(supplier) : aPurchaseOrder({ poRaw: poNorm, poNorm });
  const manualLine = anOrderLine({ purchaseOrderId: manualOrder.id, origin: 'manual', candidateKey: null });
  const rows = [
    { ...importRow(1), parsed: payload(poNumber, '宜侬') },
    { ...importRow(2), parsed: payload(poNorm, supplier) },
  ];
  const insertImportedMany = stores.orderLines.insertImportedMany;
  vi.spyOn(stores.orderLines, 'insertImportedMany').mockImplementationOnce(async (lines) => {
    await insertImportedMany(lines);
    await stores.purchaseOrders.save(manualOrder);
    await stores.orderLines.save(manualLine);
  });

  const result = await commitPoMaster(context(stores, rows));

  const orders = poNorm === null ? await stores.purchaseOrders.listNoNumber('finished') : await stores.purchaseOrders.listByPoNorm(poNorm);
  expect(orders.map(({ id }) => id)).toEqual([manualOrder.id]);
  const lines = await stores.orderLines.listByPurchaseOrder(manualOrder.id);
  expect(lines.map(({ id }) => id)).toEqual([manualLine.id, result.affectedLineIds[1]]);
});

it('批查按候选键分块并只返回同采购单的成品候选行', async () => {
  const numbered = aPurchaseOrder();
  const other = aPurchaseOrder({ poRaw: otherNumber, poNorm: otherNumber });
  const material = aPurchaseOrder({ lane: 'material' });
  const blank = noNumber('宜侬');
  const anotherBlank = noNumber('另一家');
  const blankWithoutSupplier = noNumber(null);
  const poRepo = purchaseOrderRepository(handle.db);
  const lineRepo = orderLineRepository(handle.db);
  for (const order of [numbered, other, material, { ...noNumber('宜侬'), lane: 'material' as const }, blank, anotherBlank, blankWithoutSupplier]) await poRepo.save(order);
  const candidates = [
    anOrderLine({ purchaseOrderId: numbered.id, candidateKey: 'main-1' }),
    anOrderLine({ purchaseOrderId: numbered.id, candidateKey: `${sheetName}:2` }),
    anOrderLine({ purchaseOrderId: numbered.id, candidateKey: 'main-2101' }),
    anOrderLine({ purchaseOrderId: anotherBlank.id, candidateKey: 'blank-key' }),
    anOrderLine({ purchaseOrderId: other.id, candidateKey: 'wrong-po' }),
    anOrderLine({ purchaseOrderId: material.id, candidateKey: 'material' }),
    anOrderLine({ purchaseOrderId: numbered.id, candidateKey: 'unrelated' }),
  ];
  for (const line of candidates) await lineRepo.save(line);
  const select = vi.spyOn(handle.db, 'select');
  const numbers = new Set([
    ...Array.from({ length: 2_101 }, (_, index) => `main-${index + 1}`),
    `${sheetName}:2`, 'wrong-po', 'material',
  ]);
  const repo = procurementRepository(handle.db);
  const result = await repo.finishedImportCandidates(new Map([[poNumber, numbers], [otherNumber, new Set(['another-key'])], [null, new Set(['blank-key'])]]));
  expect(result.map(({ line }) => line.id).sort()).toEqual(candidates.slice(0, 4).map(({ id }) => id).sort());
  expect(result.find(({ line }) => line.candidateKey === 'blank-key')?.poNorm).toBeNull();
  expect(select).toHaveBeenCalledTimes(2);
  select.mockRestore();
  expect(await repo.finishedOrderWithoutNumber('宜侬')).toBe(blank.id);
  expect(await repo.finishedOrderWithoutNumber(null)).toBe(blankWithoutSupplier.id);
  expect(await repo.finishedOrderWithoutNumber(' 宜侬 ')).toBeUndefined();
  expect(await repo.finishedOrderWithoutNumber('')).toBeUndefined();
});

it('内存事务分组读取候选行并复用已查到的采购单，支持旧键、跳过行和空单号', async () => {
  const { stores } = createMemory();
  const numbered = aPurchaseOrder();
  const another = aPurchaseOrder();
  const material = aPurchaseOrder({ lane: 'material' });
  const blank = noNumber('宜侬');
  const anotherBlank = noNumber('另一家');
  const blankWithoutSupplier = noNumber(null);
  for (const order of [material, numbered, another, blank, anotherBlank, blankWithoutSupplier]) await stores.purchaseOrders.save(order);
  const legacy = anOrderLine({ purchaseOrderId: numbered.id, candidateKey: `${sheetName}:2` });
  const duplicate = anOrderLine({ purchaseOrderId: another.id, candidateKey: 'main-2' });
  const crossSupplier = anOrderLine({ purchaseOrderId: anotherBlank.id, candidateKey: 'blank-key' });
  const skippedLine = anOrderLine({ purchaseOrderId: numbered.id, candidateKey: 'skipped-key' });
  for (const line of [legacy, duplicate, crossSupplier, skippedLine]) await stores.orderLines.save(line);
  const rows = Array.from({ length: 300 }, (_, index) => importRow(index + 1));
  const skipped = { ...importRow(301), action: 'skip' as const };
  const blanks = [importRow(302), importRow(303)] as const;
  const keys = new Map([
    ...rows.map((row) => [row.id, `main-${row.rowNo}`] as const),
    [skipped.id, 'skipped-key'], [blanks[0].id, 'blank-key'], [blanks[1].id, 'empty-supplier'],
  ]);
  const lookupPayloads = new Map([
    ...[...rows, skipped].map((row) => [row.id, payload(poNumber, '另一家')] as const),
    [blanks[0].id, payload('', '宜侬')], [blanks[1].id, payload(null, null)],
  ]);
  const lookupPo = vi.spyOn(stores.purchaseOrders, 'listByPoNorm');
  const lookupBlankPo = vi.spyOn(stores.purchaseOrders, 'listNoNumber');
  const lookupLines = vi.spyOn(stores.orderLines, 'listByPurchaseOrder');
  const lookup = await loadPoMasterLookup(context(stores, [...rows, skipped, ...blanks]), {
    keys, readPayload: (row) => lookupPayloads.get(row.id) ?? null,
  });

  expect(lookupPo).toHaveBeenCalledTimes(1);
  expect(lookupBlankPo).toHaveBeenCalledTimes(1);
  expect(lookupLines).toHaveBeenCalledTimes(5);
  expect(await lookup.orderId(payload(poNumber, '另一家'))).toBe(numbered.id);
  expect(await lookup.orderId(payload(poNumber, '宜侬'))).toBe(numbered.id);
  expect(await lookup.orderId(payload('', '宜侬'))).toBe(blank.id);
  expect(await lookup.orderId(payload(null, '宜侬'))).toBe(blank.id);
  expect(await lookup.orderId(payload(null, null))).toBe(blankWithoutSupplier.id);
  expect(await lookup.orderId(payload('', ' 宜侬 '))).toBeUndefined();
  expect(lookup.findLine(poNumber, ['skipped-key', `${sheetName}:301`])).toEqual(skippedLine);
  expect(lookup.findLine(poNumber, ['missing-key', `${sheetName}:2`])).toEqual(legacy);
  expect(lookup.findLine('', ['blank-key'])).toEqual(crossSupplier);
  expect(() => lookup.findLine(poNumber, ['main-2', `${sheetName}:2`])).toThrow(StateConflictError);
  expect(lookup.findLine(poNumber, ['main-1'])).toBeUndefined();
  const newSupplier = '新增供应商';
  const newPo = noNumber(newSupplier);
  await stores.purchaseOrders.save(newPo);
  lookup.rememberOrder(payload(null, newSupplier), newPo.id);
  expect(await lookup.orderId(payload(null, newSupplier))).toBe(newPo.id);
  const created = anOrderLine({ purchaseOrderId: newPo.id, candidateKey: 'new-line' });
  lookup.rememberLine(created, null);
  const updated = { ...created, qtyOrdered: 10 };
  lookup.rememberLine(updated);
  expect(lookup.findLine(null, ['new-line', 'new-line'])).toEqual(updated);
  expect(lookupPo).toHaveBeenCalledTimes(2);
  expect(lookupBlankPo).toHaveBeenCalledTimes(4);
});

function noNumber(supplierRaw: string | null): PurchaseOrder {
  return aPurchaseOrder({ poRaw: null, poNorm: null, poFormat: 'NONE', supplierRaw });
}

function context(tx: CommitContext['tx'], rows: readonly ImportRow[]): CommitContext {
  const actor = anActor('buyer');
  return {
    tx, rows, actor, at,
    batch: {
      id: entityId('po-master-lookup'), createdAt: at, updatedAt: at, fileId: entityId('po-workbook'),
      template: 'po-master-v1', factoryPartyId: null, status: 'parsed', coverage: 'full_snapshot', revision: 1,
      fileMeta: {}, stats: {}, decisions: {}, createdBy: actor.id, committedBy: null, committedAt: null,
      rolledBackBy: null, rolledBackAt: null, error: null,
    },
  };
}

function importRow(rowNo: number): ImportRow {
  return {
    id: entityId(`import-row-${rowNo}`), importBatchId: entityId('po-master-lookup'), sheetName, rowNo,
    raw: {}, parsed: {}, issues: [], action: 'create', targetId: null, skipReason: null,
  };
}

function payload(poNorm: string | null, supplier: string | null): PoMasterPayload {
  const empty = { raw: null, value: null };
  return {
    oaDemandRef: empty, supplierRaw: { raw: supplier, value: supplier }, nameRaw: empty, barcodeRaw: empty,
    qtyOrdered: empty, oaSubmittedOn: empty, oaRequiredOn: empty, plannedDurationDays: empty,
    po: { raw: poNorm, value: { poRaw: poNorm, poNorm, poFormat: poNorm ? 'PO14' : 'NONE', relatedPoRaws: [] } },
    actualStartOn: empty, firstDeliveryOn: empty, actualEndOn: empty, actualDurationDays: empty,
    factoryStockReported: empty, shippedQtyReported: empty, qtyDiffReported: empty, statusReported: empty,
  };
}

it('确认按组复用有单号的成品采购单，仅新建缺少的单头并批写订单行', async () => {
  const { stores } = createMemory();
  const purchaseOrders = purchaseOrderRepository(handle.db);
  const orderLines = orderLineRepository(handle.db);
  const procurement = procurementRepository(handle.db);
  const existing = aPurchaseOrder({ poRaw: 'PO202610129999', poNorm: 'PO202610129999', supplierRaw: '人工原值' });
  await purchaseOrders.save(existing);
  const rows = Array.from({ length: 501 }, (_, index) => {
    const number = index === 0 ? existing.poNorm : 'PO20261013' + String(Math.floor((index - 1) / 2)).padStart(4, '0');
    return { ...importRow(4000 + index), parsed: payload(number, '供应商' + index) };
  });
  const scalarLookup = vi.spyOn(purchaseOrders, 'listByPoNorm');
  const scalarSave = vi.spyOn(purchaseOrders, 'save');
  const numbers = vi.spyOn(procurement, 'finishedOrdersByNumber');
  const headers = vi.spyOn(procurement, 'insertFinishedOrders');
  const lines = vi.spyOn(orderLines, 'insertImportedMany');
  const imports = importBatchRepository(handle.db);
  const ctx = context({ ...stores, purchaseOrders, orderLines, procurement, imports }, rows);
  await imports.save(ctx.batch);
  const result = await commitPoMaster(ctx);
  expect(result.affectedLineIds).toHaveLength(501);
  expect(await orderLines.get('import-row-4000:line')).toMatchObject({ purchaseOrderId: existing.id });
  expect(await purchaseOrders.get(existing.id)).toMatchObject({ supplierRaw: '人工原值' });
  const last = await purchaseOrders.get('import-row-4499:po');
  expect(last.supplierRaw).toBe('供应商499');
  expect((await orderLines.listByPurchaseOrder(last.id)).map(({ id }) => id).sort()).toEqual(['import-row-4499:line', 'import-row-4500:line']);
  expect(scalarLookup).not.toHaveBeenCalled();
  expect(scalarSave).not.toHaveBeenCalled();
  expect(numbers.mock.calls.map(([keys]) => keys.length)).toEqual([251, 250]);
  expect(headers.mock.calls.map(([orders]) => orders.length)).toEqual([250]);
  expect(lines.mock.calls.map(([rows]) => rows.length)).toEqual([501]);
});

it('无单号的同供应商新增和已有订单更新交错时，分别批写且复用同一张无号单', async () => {
  const { stores } = createMemory();
  const orderLines = orderLineRepository(handle.db);
  const purchaseOrders = purchaseOrderRepository(handle.db);
  const procurement = procurementRepository(handle.db);
  const imports = importBatchRepository(handle.db);
  const order = aPurchaseOrder({ poNorm: 'PO20261101000001', poRaw: 'PO20261101000001' });
  await purchaseOrders.save(order);
  const rows: ImportRow[] = [];
  for (const index of [6001, 6003, 6005]) {
    const existing = anOrderLine({ purchaseOrderId: order.id, candidateKey: sheetName + ':' + index });
    await orderLines.save(existing);
    rows.push({ ...importRow(index), action: 'update', parsed: payload(order.poNorm, '更新') });
    rows.push({ ...importRow(index + 1), parsed: payload(null, '同一无号供应商') });
  }
  const ctx = context({ ...stores, orderLines, purchaseOrders, procurement, imports }, rows);
  const batch = { ...ctx.batch, id: entityId('mixed-blank'), fileId: entityId('mixed-blank-file') };
  await imports.save(batch);
  const create = vi.spyOn(orderLines, 'insertImportedMany');
  const update = vi.spyOn(orderLines, 'updateImportedMany');
  await commitPoMaster({ ...ctx, batch, rows: rows.map((row) => ({ ...row, importBatchId: batch.id })) });
  expect(create.mock.calls.map(([lines]) => lines.length)).toEqual([3]);
  expect(update.mock.calls.map(([changes]) => changes.length)).toEqual([3]);
  const blank = await purchaseOrders.get('import-row-6002:po');
  expect(blank).toMatchObject({ poNorm: null, supplierRaw: '同一无号供应商' });
  expect(await orderLines.listByPurchaseOrder(blank.id)).toHaveLength(3);
});

it('历史同号多张成品单时沿用单号查询的原有顺序', async () => {
  const { stores } = createMemory();
  const purchaseOrders = purchaseOrderRepository(handle.db);
  const procurement = procurementRepository(handle.db);
  const number = 'PO20261101999999';
  await purchaseOrders.save(aPurchaseOrder({ poNorm: number, poRaw: number }));
  await purchaseOrders.save(aPurchaseOrder({ poNorm: number, poRaw: number }));
  const candidates = await purchaseOrders.listByPoNorm(number);
  expect(candidates).toHaveLength(2);
  const parsed = payload(number, '历史供应商');
  const row = { ...importRow(7000), parsed };
  const lookup = await loadPoMasterLookup(context({ ...stores, purchaseOrders, procurement }, [row]), {
    keys: new Map([[row.id, 'new-candidate']]), readPayload: () => parsed,
  });
  expect(await lookup.orderId(parsed)).toBe(candidates[0]?.id);
});
