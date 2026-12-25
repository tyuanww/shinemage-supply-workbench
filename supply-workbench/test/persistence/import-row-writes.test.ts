import { afterAll, beforeAll, expect, it } from 'vitest';
import { makeSaveImportDecisions } from '../../packages/application/src/imports/index.js';
import { entityId, orderLineId, type ImportBatch, type ImportRow } from '../../packages/domain/src/index.js';
import { auditRepository, createDb, createUnitOfWork, importBatchRepository, migrate, orderLineRepository, requireDatabase } from '../../packages/persistence/src/index.js';
import { anOrderLine, aUser, createMemory, FixedClock } from '../../packages/testkit/src/index.js';

const at = '2026-10-12T00:00:00.000Z';
let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it('逆序批写后按行号读取全部导入行，重复 ID 以最后一行为准并覆盖旧值', async () => {
  const repo = importBatchRepository(handle.db);
  const batchId = entityId('large-preview');
  const original = row(batchId, 1);
  await repo.saveRow(original);
  const rows = Array.from({ length: 6_600 }, (_, index) => row(batchId, index + 2));
  const last: ImportRow = {
    ...original,
    importBatchId: entityId('updated-preview'),
    sheetName: '更正页',
    rowNo: 20,
    raw: { '日期': '10/12' },
    parsed: { date: null },
    issues: [{ code: 'DATE_NO_YEAR', severity: 'warning', column: '日期', raw: '10/12', message: '未指定年份' }],
    action: 'skip',
    targetId: null,
    skipReason: '人工跳过',
  };
  await repo.saveRows([
    original,
    { ...original, action: 'update', targetId: orderLineId('intermediate-target') },
    ...[...rows].reverse(),
    last,
  ]);
  await repo.saveRows([]);
  await handle.exec('analyze import_rows');
  const saved = await repo.listRows(batchId);
  expect(saved[0]).toEqual(rows[0]);
  expect(saved).toEqual(rows);
  expect(await repo.listRows(last.importBatchId)).toEqual([last]);
});

it('保存多页冲突决定遇到审计写入失败时，批次版本和行决定一并回滚', async () => {
  const repo = importBatchRepository(handle.db);
  const actor = aUser({ id: entityId('buyer-1'), roles: ['buyer'], name: '采购' });
  const batch = {
    id: entityId('decision-preview'), createdAt: at, updatedAt: at, fileId: entityId('preview-file'),
    template: 'po-master-v1', factoryPartyId: null, status: 'parsed', coverage: 'full_snapshot',
    fileMeta: {}, stats: {}, decisions: {}, revision: 1, createdBy: actor.id,
    committedBy: null, committedAt: null, rolledBackBy: null, rolledBackAt: null, error: null,
  } satisfies ImportBatch;
  const rows = Array.from({ length: 501 }, (_, index) => row(batch.id, index + 1));
  await repo.save(batch);
  await repo.saveRows(rows);
  const uow = createUnitOfWork(handle.db, (tx) => {
    const db = requireDatabase(tx);
    return { imports: importBatchRepository(db), audit: auditRepository(db) };
  });
  const save = makeSaveImportDecisions({ uow, clock: new FixedClock(at) });
  const input = {
    importBatchId: batch.id,
    expectedRevision: 1,
    decisions: { issueDecisions: {}, rowSkips: rows.map(({ id }) => ({ rowId: id, reason: '人工跳过' })), conflictResolutions: [] },
  };
  await handle.exec("alter table audit_log add constraint deny_import_decide check (action <> 'import.decide')");
  await expect(save(input, actor)).rejects.toMatchObject({ cause: { constraint: 'deny_import_decide' } });
  expect(await repo.get(batch.id)).toEqual(batch);
  expect(await repo.listRows(batch.id)).toEqual(rows);

  await handle.exec('alter table audit_log drop constraint deny_import_decide');
  await expect(save(input, actor)).resolves.toEqual({ importBatchId: batch.id });
  expect(await repo.get(batch.id)).toMatchObject({ revision: 2, decisions: input.decisions });
  expect(await repo.listRows(batch.id)).toEqual(rows.map((item) => ({ ...item, action: 'skip', skipReason: '人工跳过' })));
  expect(await auditRepository(handle.db).hasEntry?.({ actorUserId: actor.id, action: 'import.decide', entity: '导入批次', entityId: batch.id })).toBe(true);
});

it('同一订单行的多次决定保留最后状态，后续空状态覆盖旧值', async () => {
  for (const repo of [orderLineRepository(handle.db), createMemory().stores.orderLines]) {
    const line = anOrderLine({ currentSnapshotId: entityId('current') });
    await repo.save(line);
    const snapshot = {
      id: entityId('current'), orderLineId: line.id, importBatchId: entityId('preview'),
      importRowId: entityId('first'), data: { statusReported: { value: '进行中' } },
    };
    await repo.saveSnapshots([snapshot, { ...snapshot, importRowId: entityId('last'), data: { statusReported: { value: '已完成' } } }]);
    expect(await repo.reportedStatus(line.id)).toBe('已完成');
    await repo.saveSnapshots([{ ...snapshot, data: { statusReported: { value: null } } }]);
    expect(await repo.reportedStatus(line.id)).toBeNull();
  }
});

function row(importBatchId: ImportRow['importBatchId'], rowNo: number): ImportRow {
  return {
    id: entityId(`${importBatchId}:${rowNo}`), importBatchId, sheetName: '采购总表', rowNo,
    raw: { '采购数量': String(rowNo) }, parsed: { qty: rowNo }, issues: [], action: 'conflict',
    targetId: orderLineId('existing-target'), skipReason: null,
  };
}
