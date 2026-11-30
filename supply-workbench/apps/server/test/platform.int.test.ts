import { DataSourcesResponseSchema } from '@sw/contracts';
import { schema } from '@sw/persistence';
import { expect, it } from 'vitest';
import { LATEST_MIGRATION } from '../../../packages/persistence/src/migrate.js';
import { createTestServer } from './helpers/server.js';

it('健康检查报告已应用的迁移，不是写死的成功', async () => {
  const server = await createTestServer();
  const health = await server.app.inject({ method: 'GET', url: '/api/v1/health' });
  expect(health.statusCode).toBe(200);
  expect(health.json()).toEqual({ ok: true, db: 'up', migration: LATEST_MIGRATION });
  await server.close();
});

it('PUT /settings 后审计日志多一条', async () => {
  const server = await createTestServer();
  const cookie = await server.loginAs('admin');
  const before = await server.app.inject({ method: 'GET', url: '/api/v1/audit', headers: { cookie } });
  const saved = await server.app.inject({ method: 'PUT', url: '/api/v1/settings', headers: { cookie }, payload: { upcomingDays: 6 } });
  const after = await server.app.inject({ method: 'GET', url: '/api/v1/audit', headers: { cookie } });
  expect(saved.statusCode).toBe(200);
  expect(after.json().page.total).toBe(before.json().page.total + 1);
  await server.close();
});

it('定时任务调用对应用例，不会空成功', async () => {
  const server = await createTestServer();
  // U02 已接线。导入仓储还是 P02 占位，丢弃任务会失败，不会空成功。
  await expect(trigger(server.triggers, 'discard-stale-imports').run()).rejects.toThrow(/P02/);
  await expect(trigger(server.triggers, 'weekly-report-generate').run()).resolves.toBeUndefined();
  await server.close();
});

function trigger(triggers: readonly { readonly name: string; run(): Promise<void> }[], name: string) {
  const found = triggers.find((item) => item.name === name);
  if (found === undefined) throw new Error(`没有任务 ${name}`);
  return found;
}

it('数据源仅管理员可读，最近发布忽略重放和没有有效成品行的采购回执', async () => {
  const server = await createTestServer();
  try {
    const url = '/api/v1/settings/data-sources';
    const cookie = await server.loginAs('admin');
    const buyer = await server.loginAs('buyer');
    expect((await server.app.inject({ url })).statusCode).toBe(401);
    expect((await server.app.inject({ url, headers: { cookie: buyer } })).statusCode).toBe(403);
    expect((await server.app.inject({ url: '/api/v1/settings', headers: { cookie: buyer } })).statusCode).toBe(200);
    const read = async () => {
      const response = await server.app.inject({ url, headers: { cookie } });
      expect(response.statusCode, response.body).toBe(200);
      return DataSourcesResponseSchema.parse(response.json()).sources;
    };
    expect(await read()).toEqual([
      { template: 'po-master-v1', lastPublication: null },
      { template: 'factory-progress-v1', lastPublication: null },
      { template: 'batch-confirmed-arrival-v1', lastPublication: null },
    ]);
    await seedDataSourceHistory(server.db);
    expect(await read()).toEqual([
      { template: 'po-master-v1', lastPublication: { batchId: 'po-last-b', committedAt: lastCommit, coverage: 'partial', factoryName: null } },
      { template: 'factory-progress-v1', lastPublication: { batchId: 'factory-last', committedAt: lastCommit, coverage: 'full_snapshot', factoryName: '合成工厂' } },
      { template: 'batch-confirmed-arrival-v1', lastPublication: null },
    ]);
    const freshness = await server.app.inject({ url: '/api/v1/meta/freshness', headers: { cookie } });
    expect(freshness.statusCode, freshness.body).toBe(200);
    expect(freshness.json().sources).toContainEqual(expect.objectContaining({
      template: 'po-master-v1', lastCommittedAt: lastCommit,
    }));
  } finally {
    await server.close();
  }
});

const firstUpload = '2026-11-04T00:00:00.000Z';
const laterUpload = '2026-11-05T00:00:00.000Z';
const firstCommit = '2026-11-06T00:00:00.000Z';
const lastCommit = '2026-11-07T00:00:00.000Z';
const replayCommit = '2026-11-08T00:00:00.000Z';
const skippedCommit = '2026-11-09T00:00:00.000Z';

async function seedDataSourceHistory(db: Awaited<ReturnType<typeof createTestServer>>['db']) {
  await db.insert(schema.parties).values({
    id: 'factory-test', displayName: '合成工厂', isSupplier: false, isFactory: true, isOwnWarehouse: false,
    createdAt: firstUpload, updatedAt: firstUpload,
  });
  const defaults = {
    template: 'po-master-v1', status: 'committed', createdBy: 'synthetic-admin',
    createdAt: firstUpload, updatedAt: lastCommit, fileMeta: {}, decisions: {}, stats: {},
  };
  await db.insert(schema.importBatches).values([
    { ...defaults, id: 'po-created-last', fileId: 'file-created-last', createdAt: laterUpload, committedAt: firstCommit },
    { ...defaults, id: 'po-last-a', fileId: 'file-last-a', committedAt: lastCommit },
    { ...defaults, id: 'po-last-b', fileId: 'file-last-b', committedAt: lastCommit, coverage: 'partial' },
    { ...defaults, id: 'po-replay', fileId: 'file-last-b', committedAt: replayCommit, fileMeta: { procurementReplayOf: 'po-last-b' } },
    { ...defaults, id: 'po-skipped-only', fileId: 'file-skipped-only', committedAt: skippedCommit },
    { ...defaults, id: 'factory-last', fileId: 'file-factory', template: 'factory-progress-v1', factoryPartyId: 'factory-test', committedAt: lastCommit },
    { ...defaults, id: 'factory-discarded', fileId: 'file-factory-discarded', template: 'factory-progress-v1', status: 'discarded', factoryPartyId: 'factory-test' },
    { ...defaults, id: 'arrival-unconfirmed', fileId: 'file-arrival', template: 'batch-confirmed-arrival-v1', status: 'parsed' },
  ]);
  const valid = ['po-created-last', 'po-last-a', 'po-last-b', 'po-replay'];
  await db.insert(schema.importRows).values([
    ...valid.map((id) => ({ id: id + '-row', importBatchId: id, sheetName: '采购订单总表', rowNo: 2,
      raw: {}, parsed: {}, issues: [], action: 'unchanged', targetId: 'projected-order' })),
    { id: 'po-skipped-only-row', importBatchId: 'po-skipped-only', sheetName: '采购订单总表', rowNo: 2,
      raw: {}, parsed: {}, issues: [], action: 'skip', targetId: null },
  ]);
  await db.insert(schema.procurementImportFiles).values({ fileId: 'file-last-b', importBatchId: 'po-last-b' });
}
