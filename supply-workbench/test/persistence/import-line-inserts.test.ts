import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';
import { deliveryBatchId, entityId, localDate, orderLineId, type OrderLine } from '../../packages/domain/src/index.js';
import { createDb, migrate, orderLineRepository, requireDatabase } from '../../packages/persistence/src/index.js';
import { anOrderLine } from '../../packages/testkit/src/index.js';

let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it('501 条新订单行分两次插入，不回传整行', async () => {
  const lines = importedLines('bulk-insert', 501);
  const [first] = lines;
  if (first === undefined) throw new Error('需要一条合成订单行');
  const special = { ...first, qtyOrdered: 12.34567, latestImportPresence: 'missing', currentSnapshotId: entityId('snapshot') } as const;
  const input = [special, ...lines.slice(1)];
  const repo = orderLineRepository(handle.db);
  const statements = await captureStatements(() => repo.insertImportedMany(input));

  const stored = await repo.listByPurchaseOrder(first.purchaseOrderId);
  expect(stored.map(({ id }) => id).sort()).toEqual(lines.map(({ id }) => id).sort());
  expect(await repo.get(first.id)).toEqual({ ...special, qtyOrdered: 12.3457, missingInLatestImport: true });
  expect(statements).toHaveLength(2);
  expect(statements.map((statement) => statement.split(/\)\s*,\s*\(/u).length)).toEqual([500, 1]);
  for (const statement of statements) expect(statement).not.toMatch(/\breturning\b/iu);
});

it('空数组不执行 SQL', async () => {
  const repo = orderLineRepository(handle.db);
  expect(await captureStatements(() => repo.insertImportedMany([]))).toEqual([]);
});

it.each([
  { field: 'id', count: 1 },
  { field: 'id', count: 500 },
  { field: 'candidateKey', count: 1 },
  { field: 'candidateKey', count: 500 },
] as const)('追加第 $count 行后的重复 $field 使事务回滚', async ({ field, count }) => {
  const prefix = `duplicate-${field}-${count}`;
  const lines = importedLines(prefix, count + 1);
  const first = lines[0];
  const last = lines.at(-1);
  if (first === undefined || last === undefined) throw new Error('需要合成订单行');

  await expectCandidateConflict([...lines.slice(0, -1), { ...last, [field]: first[field] }]);

  const repo = orderLineRepository(handle.db);
  expect(await repo.listByPurchaseOrder(first.purchaseOrderId)).toEqual([]);
});

it.each(['id', 'candidateKey'] as const)('与已有订单行的 %s 冲突时回滚新增行并保留手工字段', async (field) => {
  const prefix = `existing-${field}`;
  const existing = anOrderLine({
    purchaseOrderId: entityId(prefix),
    candidateKey: `${prefix}-original`,
    buyerUserId: entityId('manual-buyer'),
    cancelledAt: '2026-10-12T00:00:00.000Z',
    cancelReason: '手工取消',
    nextDueBatchId: deliveryBatchId('manual-batch'),
    nextDueDate: localDate('2026-11-01'),
  });
  const repo = orderLineRepository(handle.db);
  await repo.save(existing);
  const [fresh, conflicting] = importedLines(prefix, 2);
  if (fresh === undefined || conflicting === undefined) throw new Error('需要两条合成订单行');

  await expectCandidateConflict([fresh, { ...conflicting, [field]: existing[field] }]);

  expect(await repo.listByPurchaseOrder(existing.purchaseOrderId)).toEqual([existing]);
});

function importedLines(prefix: string, count: number) {
  return Array.from({ length: count }, (_, index) => anOrderLine({
    id: orderLineId(`${prefix}-${index}`),
    purchaseOrderId: entityId(prefix),
    origin: 'import_po_master',
    latestImportPresence: 'present',
    candidateKey: `${prefix}-candidate-${index}`,
  }));
}

async function expectCandidateConflict(lines: readonly OrderLine[]): Promise<void> {
  const result = handle.db.transaction((tx) => orderLineRepository(requireDatabase(tx)).insertImportedMany(lines));
  await expect(result).rejects.toBeInstanceOf(StateConflictError);
  await expect(result).rejects.toMatchObject({ details: { state: 'candidate_key' } });
}

async function captureStatements(run: () => Promise<void>): Promise<string[]> {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  const query = vi.spyOn(client, 'query');
  try {
    await run();
    return query.mock.calls.map(([statement]) => statement);
  } finally {
    query.mockRestore();
  }
}
