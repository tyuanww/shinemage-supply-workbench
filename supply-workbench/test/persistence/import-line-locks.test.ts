import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { NotFoundError, OrderLineLockBusy } from '../../packages/application/src/shared/errors.js';
import { orderLineId } from '../../packages/domain/src/index.js';
import { createDb, type AppDatabase, type AppHandle } from '../../packages/persistence/src/client.js';
import { migrate } from '../../packages/persistence/src/migrate.js';
import { requireDatabase } from '../../packages/persistence/src/require-database.js';
import { lockImportRows, lockImportTargets } from '../../packages/persistence/src/repositories/import-line-locks.js';
import { orderLineRepository } from '../../packages/persistence/src/repositories/order-lines.js';
import { orderLines } from '../../packages/persistence/src/schema/orders.js';
import { gate, seedLine, url, withFixture } from './factory-demand-generation-fixture.js';

const at = '2026-10-12T00:00:00.000Z';
const ids = Array.from({ length: 501 }, (_, index) => `import-line-${String(index).padStart(3, '0')}`).reverse();
const duplicateId = 'import-line-500';
let handle: AppHandle;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await handle.db.insert(orderLines).values(ids.map((id) => ({
    id, purchaseOrderId: 'import-lock-order', lane: 'finished', nameRaw: `合成订单行 ${id}`,
    createdAt: at, updatedAt: at, origin: 'import_po_master', missingInLatestImport: false,
    stage: 'no_batch', stageChangedAt: at,
  })));
});

afterAll(async () => {
  await handle.close();
});

it('501 条订单行分两次加锁，保留调用顺序和当前字段', async () => {
  const { result, statements } = await captureStatements((tx) => lockImportRows(tx, [...ids, duplicateId]));
  expect(result.map(({ id, nameRaw }) => ({ id, nameRaw }))).toEqual(ids.map((id) => ({ id, nameRaw: `合成订单行 ${id}` })));
  expect(statements.map(({ parameterCount }) => parameterCount)).toEqual([500, 1]);
  for (const { sql } of statements) expect(sql).toMatch(/order by "order_lines"\."id" for update skip locked$/);
});

it('批量更新仅查询订单行 ID，空数组不查询', async () => {
  const { statements } = await captureStatements(async (tx) => {
    expect(await lockImportRows(tx, [])).toEqual([]);
    await lockImportTargets(tx, []);
    await lockImportTargets(tx, [...ids, duplicateId]);
  });
  expect(statements.map(({ parameterCount }) => parameterCount)).toEqual([500, 1]);
  for (const { sql } of statements) expect(sql).toMatch(/^select "id" from "order_lines" /);
});

it.each([
  ['整行', lockImportRows],
  ['ID', lockImportTargets],
] as const)('锁定%s时为缺失行抛出包含精确 ID 的错误', async (_projection, lock) => {
  const missing = 'missing-import-line';
  const result = handle.db.transaction(async (tx) => {
    await lock(requireDatabase(tx), [duplicateId, missing]);
  });
  await expect(result).rejects.toBeInstanceOf(NotFoundError);
  await expect(result).rejects.toMatchObject({ details: { entity: '订单行', id: missing } });
});

it.skipIf(url === undefined)('真 PostgreSQL 报告并发事务持锁的具体行并可重试', async () => {
  await withFixture(async ({ main, competing, sample }) => {
    const available = orderLineId(`${sample.id}-other`);
    const busy = sample.lineId;
    await seedLine({ db: main.db, sample, id: available });
    await seedLine({ db: main.db, sample, id: busy });
    const holding = gate();
    const editor = main.db.transaction(async (tx) => {
      const repo = orderLineRepository(requireDatabase(tx));
      const line = await repo.lock(busy);
      await repo.save({ ...line, nameRaw: '并发事务更新后的订单行' });
      await holding.hold();
    });
    try {
      await Promise.race([holding.entered, editor]);
      for (const lock of [lockImportRows, lockImportTargets]) {
        const result = competing.db.transaction(async (transaction) => {
          const tx = requireDatabase(transaction);
          await tx.execute("set local statement_timeout = '2500ms'");
          await lock(tx, [available, busy]);
        });
        await expect(result).rejects.toBeInstanceOf(OrderLineLockBusy);
        await expect(result).rejects.toMatchObject({ lineId: busy });
      }
    } finally {
      holding.release();
      await editor;
    }
    const result = await competing.db.transaction((tx) => lockImportRows(requireDatabase(tx), [available, busy]));
    expect(result.map(({ id }) => id)).toEqual([available, busy]);
    expect(result.find(({ id }) => id === busy)?.nameRaw).toBe('并发事务更新后的订单行');
  });
}, 15000);

async function captureStatements<T>(run: (tx: AppDatabase) => Promise<T>) {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  const statements: Array<{ sql: string; parameterCount: number | undefined }> = [];
  const transact = client.transaction.bind(client);
  const recording = vi.spyOn(client, 'transaction').mockImplementation((effect) => transact(async (session) => {
    const query = vi.spyOn(session, 'query');
    try {
      return await effect(session);
    } finally {
      statements.push(...query.mock.calls.map(([sql, params]) => ({ sql, parameterCount: params?.length })));
      query.mockRestore();
    }
  }));
  try {
    const result = await handle.db.transaction((tx) => run(requireDatabase(tx)));
    return { result, statements };
  } finally {
    recording.mockRestore();
  }
}
