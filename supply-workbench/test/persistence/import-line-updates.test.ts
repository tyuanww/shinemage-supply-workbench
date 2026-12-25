import { afterAll, beforeAll, expect, it } from 'vitest';
import type { ImportedOrderLineChange } from '../../packages/application/src/ports/order-line-repository.js';
import { NotFoundError } from '../../packages/application/src/shared/errors.js';
import { deliveryBatchId, entityId, localDate, orderLineId } from '../../packages/domain/src/index.js';
import { createDb, migrate, orderLineRepository, requireDatabase, schema } from '../../packages/persistence/src/index.js';
import { anOrderLine } from '../../packages/testkit/src/index.js';

const earlier = '2026-10-11T00:00:00.000Z';
const later = '2026-10-13T00:00:00.000Z';
let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it('批量更新来源字段，保留运营字段，区分空值和省略值', async () => {
  const line = anOrderLine({
    id: orderLineId("current'1"), origin: 'import_po_master', latestImportPresence: 'present',
    barcodeRaw: '0012345', nameRaw: '旧商品', qtyOrdered: 80, unit: '箱', currentSnapshotId: entityId('old-snapshot'),
    buyerUserId: entityId('buyer'), receiverPartyId: entityId('receiver'), itemId: entityId('item'),
    itemCodeRaw: 'ITEM-1', candidateKey: 'candidate-1', cancelledAt: '2026-10-12T00:00:00.000Z',
    cancelReason: '手工取消', nextDueBatchId: deliveryBatchId('active-batch'), nextDueDate: localDate('2026-11-01'),
  });
  const other = anOrderLine({
    origin: 'import_po_master', latestImportPresence: 'missing', missingInLatestImport: true,
    barcodeRaw: '0023456', nameRaw: '清空用', qtyOrdered: 5, unit: '件', currentSnapshotId: entityId('other-snapshot'),
  });
  const legacy = anOrderLine({ origin: 'import_po_master', latestImportPresence: 'present', missingInLatestImport: true });
  const repo = orderLineRepository(handle.db);
  await repo.save(line);
  await repo.save(other);
  await handle.db.insert(schema.orderLines).values({ ...legacy, qtyOrdered: null });
  const firstPatch = { nameRaw: "新商品' \"规格\"\n第 2 行", qtyOrdered: 12.34567, latestImportPresence: 'missing', updatedAt: earlier } as const;
  const secondPatch = { barcodeRaw: null, nameRaw: null, qtyOrdered: null, unit: null, currentSnapshotId: null, latestImportPresence: 'present', updatedAt: later } as const;
  const patchWithExtraFields = { ...firstPatch, buyerUserId: entityId('unexpected-buyer'), cancelReason: null };

  await runUpdates([
    { id: line.id, patch: patchWithExtraFields },
    { id: other.id, patch: secondPatch },
    { id: legacy.id, patch: { updatedAt: later } },
  ]);

  expect(await repo.get(line.id)).toEqual({ ...line, ...firstPatch, qtyOrdered: 12.3457, missingInLatestImport: true, updatedAt: line.updatedAt });
  expect(await repo.get(other.id)).toEqual({ ...other, ...secondPatch, missingInLatestImport: false });
  const stored = await handle.db.select().from(schema.orderLines);
  expect(stored.find(({ id }) => id === line.id)?.missingInLatestImport).toBe(true);
  expect(stored.find(({ id }) => id === other.id)?.missingInLatestImport).toBe(false);
  expect(stored.find(({ id }) => id === legacy.id)).toMatchObject({ latestImportPresence: 'present', missingInLatestImport: true });
});

it('重复订单行按先后更新，各自的补丁都保留', async () => {
  const line = anOrderLine({ origin: 'import_po_master', latestImportPresence: 'present', qtyOrdered: 17 });
  const other = anOrderLine();
  const repo = orderLineRepository(handle.db);
  await repo.save(line);
  await repo.save(other);

  await runUpdates([
    { id: line.id, patch: { barcodeRaw: '006789', nameRaw: '第一次', qtyOrdered: 0, latestImportPresence: 'missing', updatedAt: later } },
    { id: other.id, patch: { updatedAt: later } },
    { id: line.id, patch: { nameRaw: '第二次', currentSnapshotId: entityId('new-snapshot'), unit: '', updatedAt: earlier } },
  ]);

  expect(await repo.get(line.id)).toEqual({
    ...line, barcodeRaw: '006789', nameRaw: '第二次', qtyOrdered: 0, latestImportPresence: 'missing',
    missingInLatestImport: true, updatedAt: later, currentSnapshotId: entityId('new-snapshot'), unit: '',
  });
  expect(await repo.get(other.id)).toEqual({ ...other, updatedAt: later });
});

it('501 个订单行分两条有界更新语句写入，空批次不写入', async () => {
  const lines = Array.from({ length: 501 }, () => anOrderLine());
  await handle.db.insert(schema.orderLines).values(lines.map((line) => ({ ...line, qtyOrdered: null })));
  const changes = lines.map(({ id }, index) => ({ id, patch: { qtyOrdered: index, updatedAt: later } }));

  const batches = await handle.db.transaction(async (tx) => {
    const db = requireDatabase(tx);
    await db.execute('create temporary table import_update_counts (size integer not null)');
    await db.execute(`
      create function pg_temp.count_import_updates() returns trigger language plpgsql as $$
      begin
        insert into import_update_counts select count(*) from updated_lines;
        return null;
      end $$`);
    await db.execute(`
      create trigger count_import_updates after update on order_lines
      referencing new table as updated_lines for each statement execute function pg_temp.count_import_updates()`);
    const repo = orderLineRepository(db);
    await repo.updateImportedMany([]);
    await repo.updateImportedMany(changes);
    await db.execute('drop trigger count_import_updates on order_lines');
    return (await db.execute<{ size: number }>('select size from import_update_counts order by size')).rows;
  });

  expect(batches).toEqual([{ size: 1 }, { size: 500 }]);
  const saved = new Map((await handle.db.select().from(schema.orderLines)).map((row) => [row.id, row]));
  expect(lines.map(({ id }) => saved.get(id)?.qtyOrdered)).toEqual(changes.map(({ patch }) => patch.qtyOrdered.toFixed(4)));
});

it('更新未返回目标 ID 时报告该行并回滚同一批的其他更新', async () => {
  const line = anOrderLine();
  const suppressed = anOrderLine({ id: orderLineId('suppressed-import-update') });
  const repo = orderLineRepository(handle.db);
  await repo.save(line);
  await repo.save(suppressed);
  await handle.exec(`
    create function pg_temp.suppress_import_update() returns trigger language plpgsql as $$
    begin
      return null;
    end $$;
    create trigger suppress_import_update before update on order_lines for each row
    when (old.id = 'suppressed-import-update') execute function pg_temp.suppress_import_update();
  `);
  try {
    const changes = [line, suppressed].map(({ id }) => ({ id, patch: { qtyOrdered: 10, updatedAt: later } }));
    await expect(runUpdates(changes)).rejects.toMatchObject({ name: NotFoundError.name, details: { id: suppressed.id } });
    expect(await repo.get(line.id)).toEqual(line);
    expect(await repo.get(suppressed.id)).toEqual(suppressed);
  } finally {
    await handle.exec('drop trigger suppress_import_update on order_lines');
  }
});

function runUpdates(changes: readonly ImportedOrderLineChange[]): Promise<void> {
  return handle.db.transaction((tx) => orderLineRepository(requireDatabase(tx)).updateImportedMany(changes));
}
