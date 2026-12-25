import { afterAll, beforeAll, expect, it, vi } from 'vitest';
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
  const batch = preview('decision-preview', actor.id);
  const rows = Array.from({ length: 501 }, (_, index) => row(batch.id, index + 1));
  await repo.save(batch);
  await repo.saveRows(rows);
  const save = makeSaveImportDecisions({ uow: decisionUnitOfWork(), clock: new FixedClock(at) });
  const input = {
    importBatchId: batch.id,
    expectedRevision: 1,
    decisions: { issueDecisions: {}, rowSkips: rows.map(({ id }) => ({ rowId: id, reason: '人工跳过' })), conflictResolutions: [] },
  };
  await handle.exec("alter table audit_log add constraint deny_import_decide check (entity_id <> 'decision-preview' or action <> 'import.decide')");
  await expect(save(input, actor)).rejects.toMatchObject({ cause: { constraint: 'deny_import_decide' } });
  expect(await repo.get(batch.id)).toEqual(batch);
  expect(await repo.listRows(batch.id)).toEqual(rows);

  await handle.exec('alter table audit_log drop constraint deny_import_decide');
  await expect(save(input, actor)).resolves.toEqual({ importBatchId: batch.id });
  expect(await repo.get(batch.id)).toMatchObject({ revision: 2, decisions: input.decisions });
  expect(await repo.listRows(batch.id)).toEqual(rows.map((item) => ({ ...item, action: 'skip', skipReason: '人工跳过' })));
  expect(await auditRepository(handle.db).hasEntry?.({ actorUserId: actor.id, action: 'import.decide', entity: '导入批次', entityId: batch.id })).toBe(true);
});

it('大批次重复保存历史决定时只处理本次变化，跳过保留目标且不改其它批次', async () => {
  const repo = importBatchRepository(handle.db);
  const actor = aUser({ id: entityId('buyer-1'), roles: ['buyer'], name: '采购' });
  const batch = preview('incremental', actor.id);
  const foreign = row(entityId('other-preview'), 1);
  await repo.save(batch);
  await repo.saveRow(foreign);
  await handle.exec(`
    insert into import_rows (id, import_batch_id, sheet_name, row_no, raw, parsed, issues, action, target_id)
    select 'incremental:' || n, 'incremental', '采购总表', n, '{"unused":"raw"}', '{"unused":"parsed"}',
      '[]', 'conflict', 'original-target'
    from generate_series(1, 5000) n
  `);

  const save = makeSaveImportDecisions({ uow: decisionUnitOfWork(), clock: new FixedClock(at) });
  const resolve = (rowId: string, targetOrderLineId: string | null) => ({ rowId, targetOrderLineId });
  const change = (revision: number, decisions: Parameters<typeof save>[0]['decisions']) =>
    save({ importBatchId: batch.id, expectedRevision: revision, decisions }, actor);
  await change(1, { issueDecisions: {}, rowSkips: [], conflictResolutions: [
    resolve('incremental:1', 'chosen-target'), resolve('incremental:2', null),
  ] });

  const statements = await captureImportRowStatements(() => change(2, {
    issueDecisions: {},
    rowSkips: [{ rowId: 'incremental:1', reason: '旧理由' }, { rowId: 'incremental:1', reason: '' }],
    conflictResolutions: [
      resolve('incremental:1', 'new-target'), resolve('incremental:2', ''), resolve('incremental:2', null),
      resolve(foreign.id, 'foreign-target'), resolve('unknown-row', null),
    ],
  }));
  expect(statements.reduce((total, statement) => total + statement.rows, 0)).toBeLessThanOrEqual(1);
  expect(statements.reduce((total, statement) => total + statement.affectedRows, 0)).toBe(1);

  const repeated = await captureImportRowStatements(() => change(3, {
    issueDecisions: { DATE_NO_YEAR: 'keep_null' }, rowSkips: [], conflictResolutions: [],
  }));
  expect(repeated).toEqual([]);

  const saved = await repo.get(batch.id);
  const rows = await repo.listRows(batch.id);
  expect(saved).toMatchObject({ revision: 4, decisions: {
    issueDecisions: { DATE_NO_YEAR: 'keep_null' }, rowSkips: [{ rowId: 'incremental:1', reason: '' }],
    conflictResolutions: [
      resolve('incremental:1', 'new-target'), resolve('incremental:2', null),
      resolve(foreign.id, 'foreign-target'), resolve('unknown-row', null),
    ],
  } });
  expect(rows.slice(0, 3)).toMatchObject([
    { action: 'skip', targetId: 'chosen-target', skipReason: '', raw: { unused: 'raw' }, parsed: { unused: 'parsed' } },
    { action: 'create', targetId: null, skipReason: null },
    { action: 'conflict', targetId: 'original-target', skipReason: null },
  ]);
  expect(await repo.listRows(foreign.importBatchId)).toEqual([foreign]);
  await expect(change(4, {
    issueDecisions: {}, rowSkips: [], conflictResolutions: [resolve('incremental:1', '')],
  })).rejects.toThrow('冲突目标订单行编号无效');
  expect(await repo.get(batch.id)).toEqual(saved);
  expect(await repo.listRows(batch.id)).toEqual(rows);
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

function preview(id: string, actorId: ImportBatch['createdBy']): ImportBatch {
  return {
    id: entityId(id), createdAt: at, updatedAt: at, fileId: entityId('preview-file'),
    template: 'po-master-v1', factoryPartyId: null, status: 'parsed', coverage: 'full_snapshot',
    fileMeta: {}, stats: {}, decisions: {}, revision: 1, createdBy: actorId,
    committedBy: null, committedAt: null, rolledBackBy: null, rolledBackAt: null, error: null,
  };
}

function decisionUnitOfWork() {
  return createUnitOfWork(handle.db, (tx) => {
    const db = requireDatabase(tx);
    return { imports: importBatchRepository(db), audit: auditRepository(db) };
  });
}

async function captureImportRowStatements(effect: () => Promise<unknown>) {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  const statements: Array<{ readonly rows: number; readonly affectedRows: number }> = [];
  const transact = client.transaction.bind(client);
  const transaction = vi.spyOn(client, 'transaction').mockImplementation((run) => transact(async (session) => {
    const query = session.query.bind(session);
    const trace = vi.spyOn(session, 'query').mockImplementation(async (sql, ...params) => {
      const result = await query(sql, ...params);
      if (sql.includes('"import_rows"')) {
        statements.push({ rows: result.rows.length, affectedRows: result.affectedRows ?? 0 });
      }
      return result;
    });
    try {
      return await run(session);
    } finally {
      trace.mockRestore();
    }
  }));
  try {
    await effect();
    return statements;
  } finally {
    transaction.mockRestore();
  }
}

function row(importBatchId: ImportRow['importBatchId'], rowNo: number): ImportRow {
  return {
    id: entityId(`${importBatchId}:${rowNo}`), importBatchId, sheetName: '采购总表', rowNo,
    raw: { '采购数量': String(rowNo) }, parsed: { qty: rowNo }, issues: [], action: 'conflict',
    targetId: orderLineId('existing-target'), skipReason: null,
  };
}
