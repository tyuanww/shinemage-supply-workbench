import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';
import { entityId, type PurchaseOrder } from '../../packages/domain/src/index.js';
import { createDb, migrate, requireDatabase, type AppHandle } from '../../packages/persistence/src/index.js';
import { procurementRepository } from '../../packages/persistence/src/repositories/procurement.js';
import { purchaseOrderRepository } from '../../packages/persistence/src/repositories/purchase-orders.js';
import { aPurchaseOrder } from '../../packages/testkit/src/index.js';

let handle: AppHandle;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it('分块读取精确匹配单号的成品采购单，保留同单号的历史记录', async () => {
  const first = numberedOrder('PO202610120001');
  const duplicate = numberedOrder('PO202610120001');
  const last = numberedOrder('PO202610120002');
  const material = aPurchaseOrder({ lane: 'material' });
  const blank = aPurchaseOrder({ poRaw: null, poNorm: null, poFormat: 'NONE' });
  const empty = aPurchaseOrder({ poRaw: null, poNorm: '', poFormat: 'NONE' });
  const different = aPurchaseOrder({ poNorm: 'po202610120001' });
  const orders = purchaseOrderRepository(handle.db);
  for (const order of [first, duplicate, last, material, blank, empty, different]) await orders.save(order);

  const query = spyOnQuery();
  try {
    const repo = procurementRepository(handle.db);
    expect(await repo.finishedOrdersByNumber([])).toEqual([]);
    expect(await repo.finishedOrdersByNumber([''])).toEqual([]);
    const filler = Array.from({ length: 1_999 }, (_, index) => `unused-${index}`);
    const result = await repo.finishedOrdersByNumber(['PO202610120001', ...filler, 'PO202610120002', 'PO202610120001', '']);
    expect([...result].sort((left, right) => left.id.localeCompare(right.id))).toEqual(
      [first, duplicate, last].map(({ id, poNorm }) => ({ id, poNorm })).sort((left, right) => left.id.localeCompare(right.id)),
    );
    expect(query.mock.calls.map(([, params]) => params?.length)).toEqual([2_001, 2]);
  } finally {
    query.mockRestore();
  }
});

it('分块插入成品采购单，完整保留表头字段', async () => {
  const poNorm = 'PO202610120003';
  const header = aPurchaseOrder({
    poRaw: ` ${poNorm} `, poNorm, relatedPoRaws: ['PO202610120004', 'PO202610120005'],
    supplierPartyId: entityId('supplier'), supplierRaw: '供应商甲', oaDemandRef: 'OA-101',
    createdAt: '2026-10-12T00:00:00.000Z', updatedAt: '2026-10-13T00:00:00.000Z',
  });
  const numbered = [header, ...Array.from({ length: 499 }, () => numberedOrder(poNorm))];
  const blank = aPurchaseOrder({ poRaw: null, poNorm: null, poFormat: 'NONE', supplierRaw: null });
  const query = spyOnQuery();
  try {
    const repo = procurementRepository(handle.db);
    await repo.insertFinishedOrders([]);
    await repo.insertFinishedOrders([...numbered, blank]);
    const columnCount = Object.keys(header).length;
    expect(query.mock.calls.map(([, params]) => params?.length)).toEqual([500 * columnCount, columnCount]);
  } finally {
    query.mockRestore();
  }
  const orders = purchaseOrderRepository(handle.db);
  const saved = await orders.listByPoNorm(poNorm);
  expect(new Map(saved.map((order) => [order.id, order]))).toEqual(new Map(numbered.map((order) => [order.id, order])));
  expect(await orders.get(blank.id)).toEqual(blank);
});

it.each(['已有表头', '本批表头'])('第二块的 ID 与%s冲突时回滚整次写入', async (conflictWith) => {
  const poNorm = 'PO202610120006';
  const existing = numberedOrder('PO202610120007');
  const first = numberedOrder(poNorm);
  const orders = purchaseOrderRepository(handle.db);
  await orders.save(existing);
  const repeated = { ...first, id: conflictWith === '已有表头' ? existing.id : first.id, supplierRaw: '重复 ID' };
  const batch = [first, ...Array.from({ length: 499 }, () => numberedOrder(poNorm)), repeated];

  const result = handle.db.transaction((tx) => procurementRepository(requireDatabase(tx)).insertFinishedOrders(batch));
  await expect(result).rejects.toBeInstanceOf(StateConflictError);
  await expect(result).rejects.toMatchObject({ details: { state: 'candidate_key' } });
  expect(await orders.listByPoNorm(poNorm)).toEqual([]);
  expect(await orders.get(existing.id)).toEqual(existing);
});

function numberedOrder(poNorm: string): PurchaseOrder {
  return aPurchaseOrder({ poRaw: poNorm, poNorm });
}

function spyOnQuery() {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  return vi.spyOn(client, 'query');
}
