import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createDb, importQueries, migrate, type AppHandle } from '../../packages/persistence/src/index.js';
import { importBatches, importRows } from '../../packages/persistence/src/schema/archive.js';
import { itemCodes, parties, partyAliases, storedFiles, users } from '../../packages/persistence/src/schema/platform.js';

const at = '2026-10-12T00:00:00.000Z';
const mainBatch = 'po-with-suppliers';
let handle: AppHandle;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seedBatchReferences();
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

it('详情按规范值跨条码、货号去重，任一类型或状态存在就识别为已收录', async () => {
  const summary = await importQueries(handle.db).getBatch({ importBatchId: 'current' });
  expect(summary.stats).toMatchObject({ pendingCodes: 2, rows: 4 });
  expect(summary.file).toEqual({ originalName: '本批.xlsx', size: 88, sha256: 'current-file' });
  expect(summary.createdBy).toEqual({ id: 'creator', name: '录入人' });
  expect(summary.committedBy).toEqual({ id: 'reviewer', name: '审核人' });
  expect(summary.factoryParty).toEqual({ id: 'factory', displayName: '本厂', rawName: null });
});

it('批次详情只核对本批编码和关联记录，旧批次可沿用文件大小和原始 ID', async () => {
  const queries = importQueries(handle.db);
  const details = await captureStatements(() => queries.getBatch({ importBatchId: 'current' }));
  expectReferenceRows(details, 2);
  expect(readCounts(details, 'item_codes')).toEqual([1]);
  const missing = await captureStatements(async () => {
    const summary = await queries.getBatch({ importBatchId: 'previous' });
    expect(summary.stats.pendingCodes).toBe(0);
    expect(summary.file).toEqual({ originalName: 'legacy', size: 42, sha256: 'legacy' });
    expect(summary.createdBy).toEqual({ id: 'missing', name: 'missing' });
    expect(summary.factoryParty).toEqual({ id: 'gone', displayName: null, rawName: null });
  });
  expect(readCounts(missing, 'item_codes')).toEqual([]);
});

it('历史仅查当前页的引用，不加载编码或其他页的用户、工厂与文件', async () => {
  const loadPage = (page: number) => importQueries(handle.db).listBatches({ template: 'bom-v1', page, pageSize: 1 });
  const first = await captureStatements(async () => {
    const result = await loadPage(1);
    expect(result.page.total).toBe(3);
    expect(result.items).toMatchObject([{ id: 'current', originalName: '本批.xlsx', factoryParty: { displayName: '本厂' }, createdBy: { name: '录入人' } }]);
  });
  expectReferenceRows(first, 1);
  expect(readCounts(first, 'item_codes')).toEqual([]);
  expect((await loadPage(2)).items).toMatchObject([{ id: 'previous', originalName: 'legacy' }]);
  const all = await captureStatements(async () => {
    const result = await importQueries(handle.db).listBatches({ template: 'bom-v1' });
    expect(result.items.map(({ originalName }) => originalName)).toEqual(['本批.xlsx', 'legacy', '其他批次.xlsx']);
  });
  for (const table of ['users', 'parties', 'stored_files']) expect(readCounts(all, table)).toEqual([2]);
  const empty = await captureStatements(async () => {
    expect(await loadPage(4)).toEqual({ items: [], page: { page: 4, pageSize: 1, total: 3 } });
  });
  expect(empty.map(({ sql }) => sql).join(' ')).not.toMatch(/from "(users|parties|item_codes|stored_files)"/);
});

type Statement = { sql: string; params: unknown[] | undefined; rows: number };

function readCounts(statements: readonly Statement[], table: string) {
  return statements.filter(({ sql }) => sql.includes(`from "${table}"`)).map(({ rows }) => rows);
}

function expectReferenceRows(statements: readonly Statement[], userCount: number) {
  expect(readCounts(statements, 'users')).toEqual([userCount]);
  expect(readCounts(statements, 'parties')).toEqual([1]);
  expect(readCounts(statements, 'stored_files')).toEqual([1]);
}

async function seedBatchReferences() {
  const { db } = handle;
  const timestamps = { createdAt: at, updatedAt: at };
  const batch = { ...timestamps, template: 'bom-v1', fileMeta: { bytes: 42 }, status: 'committed', stats: {}, decisions: {} };
  await db.insert(importBatches).values([
    { ...batch, id: 'current', fileId: 'current-file', factoryPartyId: 'factory', createdBy: 'creator', committedBy: 'reviewer' },
    { ...batch, id: 'other', createdAt: '2026-10-10T00:00:00.000Z', fileId: 'other-file', factoryPartyId: 'other', createdBy: 'other' },
    { ...batch, id: 'previous', createdAt: '2026-10-11T00:00:00.000Z', fileId: 'legacy', factoryPartyId: 'gone', createdBy: 'missing' },
  ]);
  await db.insert(users).values([{ id: 'creator', name: '录入人' }, { id: 'reviewer', name: '审核人' }, { id: 'other', name: '无关用户' }].map((user) => ({
    ...timestamps, ...user, active: true, roles: [],
  })));
  const factory = { ...timestamps, isSupplier: false, isFactory: true, isOwnWarehouse: false };
  await db.insert(parties).values([
    { ...factory, id: 'factory', displayName: '本厂' },
    { ...factory, id: 'other', displayName: '无关工厂' },
  ]);
  const file = { ...timestamps, size: 88, mime: 'application/octet-stream', storedPath: 'file', uploadedBy: 'creator' };
  await db.insert(storedFiles).values([
    { ...file, id: 'other-file', sha256: 'other-file', originalName: '其他批次.xlsx' },
    { ...file, id: 'current-file', sha256: 'different-hash', originalName: '无关.xlsx' },
    { ...file, id: 'legacy-id', sha256: 'current-file', originalName: '本批.xlsx' },
  ]);
  await seedCodes();
}

async function seedCodes() {
  const { db } = handle;
  const code = { createdAt: at, updatedAt: at, codeRaw: 'K 1', codeNorm: 'K 1', status: 'pending' };
  await db.insert(itemCodes).values([
    { ...code, id: 'a', codeType: 'barcode' },
    { ...code, id: 'b', codeType: 'erp_70', status: 'approved' },
    { ...code, id: 'c', codeType: 'barcode', codeRaw: 'B', codeNorm: 'B', status: 'rejected' },
  ]);
  await db.insert(importRows).values([
    ['Ｋ　１', 'missing'], ['missing', 'B'], [' K  1 ', '　'], ['', 123],
  ].map(([item, barcode], index) => ({
    id: `code-${index}`, importBatchId: 'current', sheetName: '明细', rowNo: index + 1, raw: {}, issues: [], action: 'skip',
    parsed: { itemCodeRaw: { value: item }, barcodeRaw: { value: barcode } },
  })));
}

async function captureAliasStatements(run: () => Promise<unknown>) {
  return (await captureStatements(run)).filter(({ sql }) => sql.includes('from "party_aliases"'));
}

async function captureStatements(run: () => Promise<unknown>) {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  const statements: Statement[] = [];
  const query = vi.spyOn(client, 'query');
  function collect(spy: typeof query) {
    for (const [index, [sql, params]] of spy.mock.calls.entries()) {
      const result = spy.mock.settledResults[index];
      if (result?.type !== 'fulfilled') throw new Error('未取得查询结果');
      statements.push({ sql, params, rows: result.value.rows.length });
    }
  }
  const transact = client.transaction.bind(client);
  const transaction = vi.spyOn(client, 'transaction').mockImplementation((effect) => transact(async (session) => {
    const sessionQuery = vi.spyOn(session, 'query');
    try {
      return await effect(session);
    } finally {
      collect(sessionQuery);
      sessionQuery.mockRestore();
    }
  }));
  try {
    await run();
    collect(query);
    return statements;
  } finally {
    transaction.mockRestore();
    query.mockRestore();
  }
}
