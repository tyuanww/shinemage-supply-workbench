import { afterAll, beforeAll, expect, it } from 'vitest';
import { entityId, orderLineId, type ImportBatch, type ImportRow } from '../../packages/domain/src/index.js';
import { auditRepository, createDb, factoryReportRepository, importBatchRepository, migrate } from '../../packages/persistence/src/index.js';
import { actor, at, commitWith, preview, previewRow } from './bulk-import-fixture.js';

let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it('快照按类型分块写入，换序后仅继承唯一关联，审计失败回滚报告和快照退休', async () => {
  const imports = importBatchRepository(handle.db);
  const reports = factoryReportRepository(handle.db);
  const commit = commitWith(handle.db);
  const first = preview('factory-first', { template: 'factory-progress-v1' });
  const shipment = (rowNo: number, key: string) => shipmentRow(first, { rowNo, fingerprint: key });
  await imports.save(first);
  await imports.saveRows([
    ...Array.from({ length: 501 }, (_, i) => shipment(i + 2, `shipment-${i}`)),
    shipment(510, 'duplicate'), shipment(511, 'duplicate'),
    { ...previewRow(first, { rowNo: 512, sheetName: '库存数量汇总', parsed: { fingerprint: 'stock' } }), raw: { qtyOnHand: { value: 28 } } },
    previewRow(first, { rowNo: 513, sheetName: '在途订单汇总', parsed: { fingerprint: 'transit', qtyRequired: { value: 42 } } }),
    previewRow(first, { rowNo: 514, sheetName: '物料需求', parsed: { fingerprint: 'demand', role: 'material', slots: [{ index: 1, date: '2026-10-20', qty: 7 }] } }),
    previewRow(first, { rowNo: 515, sheetName: '排产计划', parsed: { fingerprint: 'schedule' } }),
    previewRow(first, { rowNo: 516, sheetName: '包材组合', parsed: { fingerprint: 'combo' } }),
    previewRow(first, { rowNo: 517, sheetName: '客供原料登记表', parsed: { fingerprint: 'receipt' } }),
  ]);
  await handle.exec(`
    create table factory_insert_counts (size integer not null);
    create function count_factory_inserts() returns trigger language plpgsql as $$
    begin
      insert into factory_insert_counts select count(*) from inserted_shipments;
      return null;
    end $$;
    create trigger count_factory_inserts after insert on factory_shipment_rows
      referencing new table as inserted_shipments for each statement execute function count_factory_inserts();
  `);
  await commit(first);
  expect((await handle.db.execute<{ size: number }>('select size from factory_insert_counts order by size')).rows).toEqual([{ size: 3 }, { size: 500 }]);
  expect(await reports.listSnapshotCarryRows?.(first.id)).toHaveLength(509);
  expect((await reports.get(reportId(first, 513))).inTransit?.qtyRequired).toBe(42);
  expect((await reports.get(reportId(first, 514))).demand?.slots).toEqual([{ index: 1, date: '2026-10-20', qty: 7 }]);
  await handle.exec('drop trigger count_factory_inserts on factory_shipment_rows');

  for (const rowNo of [2, 510, 511]) {
    const report = await reports.get(reportId(first, rowNo));
    await reports.save({ ...report, linkedOrderLineId: orderLineId(`line-${rowNo}`), linkStatus: 'manual', linkReason: '人工核对' });
  }

  const next = preview('factory-next', { template: 'factory-progress-v1' });
  await imports.save(next);
  await imports.saveRows([
    { ...shipmentRow(next, { rowNo: 2, fingerprint: 'duplicate' }), action: 'unchanged' },
    { ...shipmentRow(next, { rowNo: 3, fingerprint: 'shipment-0' }), action: 'unchanged' },
    { ...shipmentRow(next, { rowNo: 4, fingerprint: 'shipment-1' }), action: 'skip' },
  ]);
  await handle.exec("alter table audit_log add constraint deny_factory_commit check (entity_id <> 'factory-next')");
  await expect(commit(next)).rejects.toMatchObject({ cause: { constraint: 'deny_factory_commit' } });
  expect(await reports.listSnapshotCarryRows?.(next.id)).toEqual([]);
  expect(await imports.get(next.id)).toMatchObject({ status: 'parsed', revision: 1 });
  expect(await imports.get(first.id)).toMatchObject({ supersededAt: null });

  await handle.exec('alter table audit_log drop constraint deny_factory_commit');
  await commit(next);
  expect(await imports.get(first.id)).toMatchObject({ supersededAt: at });
  expect(await imports.get(next.id)).toMatchObject({ status: 'committed', revision: 2, supersededAt: null });
  expect(await reports.get(reportId(next, 2))).toMatchObject({ fingerprint: 'duplicate', linkStatus: 'unlinked' });
  expect(await reports.get(reportId(next, 3))).toMatchObject({ fingerprint: 'shipment-0', linkedOrderLineId: 'line-2', linkStatus: 'manual', linkReason: '人工核对', shipment: { qty: 12 } });
  expect(await reports.listSnapshotCarryRows?.(next.id)).toHaveLength(2);
  expect(await auditRepository(handle.db).hasEntry?.({ actorUserId: actor.id, action: 'import.commit', entity: '导入批次', entityId: next.id })).toBe(true);
});

function shipmentRow(batch: ImportBatch, { rowNo, fingerprint }: { readonly rowNo: number; readonly fingerprint: string }): ImportRow {
  return previewRow(batch, { rowNo, sheetName: '成品出货明细', parsed: { fingerprint, qty: { raw: '12', value: 12 } } });
}

function reportId(batch: ImportBatch, rowNo: number): string {
  return entityId(`${batch.id}:${rowNo}:report`);
}
