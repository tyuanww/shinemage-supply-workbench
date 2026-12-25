import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createDb, importQueries, migrate, type AppHandle } from '../../packages/persistence/src/index.js';
import { importBatches, importRows } from '../../packages/persistence/src/schema/archive.js';
import { partyAliases } from '../../packages/persistence/src/schema/platform.js';

const at = '2026-10-12T00:00:00.000Z';
const mainBatch = 'po-with-suppliers';
let handle: AppHandle;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await handle.db.insert(importBatches).values([mainBatch, 'no-rows', 'no-suppliers'].map((id) => ({
    id, createdAt: at, updatedAt: at, fileId: id, fileMeta: { bytes: 1 }, template: 'po-master-v1',
    status: 'parsed', stats: {}, decisions: {}, createdBy: 'buyer',
  })));
  const supplierValues = ['　ＡＣＭＥ　厂Ａ ', 'ACME  厂A', '待审厂', ' 待审厂 ', '拒绝厂', '　', '历史别名10', '新供应商'];
  const missingSuppliers = [{}, { supplierRaw: { value: '' } }, { supplierRaw: { value: 42 } }];
  await handle.db.insert(importRows).values([
    ...supplierValues.map((value, index) => ({
      id: `supplier-${index}`, importBatchId: mainBatch, sheetName: '采购单', rowNo: index + 1,
      raw: {}, parsed: { supplierRaw: { value } }, issues: [], action: value === '新供应商' ? 'skip' : 'create',
    })),
    ...missingSuppliers.map((parsed, index) => ({
      id: `no-supplier-${index}`, importBatchId: 'no-suppliers', sheetName: '采购单', rowNo: index + 1,
      raw: {}, parsed, issues: [], action: 'skip',
    })),
  ]);
  await handle.db.insert(partyAliases).values([
    { normName: 'ACME 厂A', status: 'approved' },
    { normName: '待审厂', status: 'pending' },
    { normName: '拒绝厂', status: 'rejected' },
  ].map(({ normName, status }) => ({
    id: normName, rawName: normName, normName, status, createdAt: at, updatedAt: at, seenCount: 1,
  })));
  await handle.exec(`
    insert into party_aliases (id, created_at, updated_at, raw_name, norm_name, status, first_seen_import_batch_id, seen_count)
    select 'history-' || n, now(), now(), '历史别名' || n, '历史别名' || n, 'approved', 'old-batch', 1
    from generate_series(1, 1000) n
  `);
});

afterAll(async () => {
  await handle.close();
});

it('批次详情按供应商规范名去重，仅排除已通过的别名', async () => {
  const summary = await importQueries(handle.db).getBatch({ importBatchId: mainBatch });
  expect(summary.stats).toMatchObject({ rows: 8, pendingAliases: 4, byAction: { create: 7, skip: 1 } });
});

it('批次详情仅查询本批供应商的审核结果', async () => {
  const aliases = await captureAliasStatements(() => importQueries(handle.db).getBatch({ importBatchId: mainBatch }));
  expect(aliases).toHaveLength(1);
  const [statement] = aliases;
  expect(statement?.sql).toMatch(/\bcount\(\*\) from "party_aliases" where\b/);
  expect(statement?.params).toHaveLength(2);
  expect(statement?.params).toContain('approved');
  const encodedNames = statement?.params?.find((param) => typeof param === 'string' && param.startsWith('['));
  const names: unknown = typeof encodedNames === 'string' ? JSON.parse(encodedNames) : [];
  expect(names).toEqual(expect.arrayContaining(['ACME 厂A', '待审厂', '拒绝厂', '', '历史别名10', '新供应商']));
  expect(names).toHaveLength(6);
});

it.each(['no-rows', 'no-suppliers'])('批次 %s 无供应商时待处理为零，且无需查询别名', async (importBatchId) => {
  const aliases = await captureAliasStatements(async () => {
    const summary = await importQueries(handle.db).getBatch({ importBatchId });
    expect(summary.stats.pendingAliases).toBe(0);
  });
  expect(aliases).toEqual([]);
});

it('列出导入历史批次时无需查询别名', async () => {
  const aliases = await captureAliasStatements(async () => {
    const result = await importQueries(handle.db).listBatches({ template: 'po-master-v1', pageSize: 10 });
    expect(result.page.total).toBe(3);
    expect(result.items).toContainEqual(expect.objectContaining({ id: mainBatch, status: 'parsed' }));
  });
  expect(aliases).toEqual([]);
});

async function captureAliasStatements(run: () => Promise<unknown>) {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  const statements: { sql: string; params: unknown[] | undefined }[] = [];
  const query = vi.spyOn(client, 'query');
  const transact = client.transaction.bind(client);
  const transaction = vi.spyOn(client, 'transaction').mockImplementation((effect) => transact(async (session) => {
    const sessionQuery = vi.spyOn(session, 'query');
    try {
      return await effect(session);
    } finally {
      statements.push(...sessionQuery.mock.calls.map(([sql, params]) => ({ sql, params })));
      sessionQuery.mockRestore();
    }
  }));
  try {
    await run();
    statements.push(...query.mock.calls.map(([sql, params]) => ({ sql, params })));
    return statements.filter(({ sql }) => sql.includes('from "party_aliases"'));
  } finally {
    transaction.mockRestore();
    query.mockRestore();
  }
}
