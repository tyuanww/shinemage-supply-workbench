import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { loadPoMasterLookup } from '../../packages/application/src/imports/commit/po-master-lookup.js';
import type { CommitContext } from '../../packages/application/src/imports/commit/context.js';
import type { PoMasterPayload } from '../../packages/application/src/ports/parsed-rows.js';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';
import { entityId, type ImportRow, type PurchaseOrder } from '../../packages/domain/src/index.js';
import { createDb, migrate } from '../../packages/persistence/src/index.js';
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

it('批查只返回成品 PO 和请求的候选行，重复 PO 的查询数不随行数增加', async () => {
  const numbered = aPurchaseOrder();
  const other = aPurchaseOrder({ poRaw: otherNumber, poNorm: otherNumber });
  const material = aPurchaseOrder({ lane: 'material' });
  const blank = noNumber('宜侬');
  const anotherBlank = noNumber('另一家');
  const blankWithoutSupplier = noNumber(null);
  const poRepo = purchaseOrderRepository(handle.db);
  const lineRepo = orderLineRepository(handle.db);
  for (const order of [numbered, other, material, blank, anotherBlank, blankWithoutSupplier]) await poRepo.save(order);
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
  const result = await procurementRepository(handle.db).finishedForImport({
    poNumbers: [poNumber, otherNumber],
    blankSuppliers: ['宜侬', null],
    candidatesByPo: new Map([[poNumber, numbers], [otherNumber, new Set(['another-key'])], [null, new Set(['blank-key'])]]),
  });
  expect(result.numberedOrders.map(({ id }) => id).sort()).toEqual([numbered.id, other.id].sort());
  expect(result.blankOrders.map(({ id }) => id).sort()).toEqual([blank.id, blankWithoutSupplier.id].sort());
  expect(result.candidates.map(({ line }) => line.id).sort()).toEqual(candidates.slice(0, 4).map(({ id }) => id).sort());
  expect(result.candidates.find(({ line }) => line.candidateKey === 'blank-key')?.poNorm).toBeNull();
  expect(select.mock.calls.length).toBeLessThanOrEqual(6);
  select.mockRestore();
});

it('内存事务按每个 PO 读取一次，支持旧键、跳过行、空单号和事务中的写入', async () => {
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

  expect(lookup.orderId(payload(poNumber, '另一家'))).toBe(numbered.id);
  expect(lookup.orderId(payload('', '宜侬'))).toBe(blank.id);
  expect(lookup.orderId(payload(null, null))).toBe(blankWithoutSupplier.id);
  expect(lookup.orderId(payload('', ' 宜侬 '))).toBeUndefined();
  expect(lookup.findLine(poNumber, ['skipped-key', `${sheetName}:301`])).toEqual(skippedLine);
  expect(lookup.findLine(poNumber, ['missing-key', `${sheetName}:2`])).toEqual(legacy);
  expect(lookup.findLine('', ['blank-key'])).toEqual(crossSupplier);
  expect(() => lookup.findLine(poNumber, ['main-2', `${sheetName}:2`])).toThrow(StateConflictError);
  expect(lookup.findLine(poNumber, ['main-1'])).toBeUndefined();
  const newPo = noNumber('新增供应商');
  lookup.rememberOrder(newPo);
  expect(lookup.orderId(payload(null, '新增供应商'))).toBe(newPo.id);
  const created = anOrderLine({ purchaseOrderId: newPo.id, candidateKey: 'new-line' });
  lookup.rememberLine(created);
  const updated = { ...created, qtyOrdered: 10 };
  lookup.rememberLine(updated);
  expect(lookup.findLine(null, ['new-line', 'new-line'])).toEqual(updated);
  expect(lookupPo).toHaveBeenCalledTimes(1);
  expect(lookupBlankPo).toHaveBeenCalledTimes(1);
  expect(lookupLines).toHaveBeenCalledTimes(5);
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
