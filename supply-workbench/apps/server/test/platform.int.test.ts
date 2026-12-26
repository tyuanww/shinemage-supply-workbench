import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DataSourcesResponseSchema } from '@sw/contracts';
import { createDb, fileStore, importBatchRepository, migrate, schema, seed } from '@sw/persistence';
import { expect, it, vi } from 'vitest';
import { LATEST_MIGRATION } from '../../../packages/persistence/src/migrate.js';
import { composePlatform, platformHealth } from '../src/composition/platform.js';
import { bossScheduler, type BossQueue } from '../src/jobs/boss.js';
import { registerJobs } from '../src/jobs/runner.js';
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

it('平台组装的周报任务能执行', async () => {
  const server = await createTestServer();
  try {
    const weekly = server.triggers.find((trigger) => trigger.name === 'weekly-report-generate');
    if (weekly === undefined) throw new Error('未注册周报任务');
    await expect(weekly.run()).resolves.toBeUndefined();
  } finally {
    await server.close();
  }
});

it('每日凌晨 3 点的任务放弃满 7 天的待提交导入，保留原件且重跑不重复记账', async () => {
  const { db, exec, close } = await createDb({ driver: 'pglite' });
  const uploadDir = await mkdtemp(path.join(tmpdir(), 'sw-expired-imports-'));
  try {
    await migrate(exec);
    await seed(exec);
    const timeZone = 'Asia/Shanghai';
    const files = fileStore(uploadDir);
    const bytes = new TextEncoder().encode('采购单,数量\nPO-TEST,3\n');
    const file = await files.put({ bytes, originalName: 'synthetic.csv', mime: 'text/csv' });
    const staleAt = '2026-10-05T00:00:00.000Z';
    const freshAt = '2026-10-05T17:00:00.000Z';
    const imported = {
      template: 'po-master-v1', fileMeta: {}, decisions: {}, stats: {},
      createdBy: '0199f0a0-0000-7000-8000-000000000002', createdAt: staleAt, updatedAt: staleAt,
    };
    await db.insert(schema.importBatches).values([
      { ...imported, id: 'stale-parse', fileId: file.sha256, status: 'parsed', revision: 3 },
      { ...imported, id: 'fresh-parse', fileId: 'fresh-file', status: 'parsed', createdAt: freshAt, updatedAt: freshAt },
      { ...imported, id: 'committed', fileId: 'committed-file', status: 'committed', committedAt: staleAt, revision: 1 },
    ]);

    const pending = await importBatchRepository(db).list('parsed');
    expect(pending.map((batch) => batch.id).sort()).toEqual(['fresh-parse', 'stale-parse']);
    const { triggers } = composePlatform({ db, timeZone, weeklyCron: null, files, health: () => platformHealth(exec) });
    const workers = new Map<string, () => Promise<void>>();
    const schedules: Parameters<BossQueue['schedule']>[0][] = [];
    await registerJobs(bossScheduler({
      createQueue: async () => undefined,
      work: async (name, run) => { workers.set(name, run); return name; },
      schedule: async (schedule) => { schedules.push(schedule); },
    }, timeZone), triggers);
    expect(schedules).toEqual([{ name: 'discard-stale-imports', cron: '0 3 * * *', options: { tz: 'Asia/Shanghai' } }]);
    const run = workers.get('discard-stale-imports');
    if (run === undefined) throw new Error('未注册过期导入清理任务');

    const readBatches = () => db.select().from(schema.importBatches).orderBy(schema.importBatches.id);
    const readAudit = () => db.select().from(schema.auditLog);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-11T19:00:00.000Z'));
    await run();
    const batches = await readBatches();
    expect(batches).toMatchObject([
      { id: 'committed', status: 'committed', revision: 1 },
      { id: 'fresh-parse', status: 'parsed', revision: 0 },
      { id: 'stale-parse', status: 'discarded', revision: 4, fileId: file.sha256 },
    ]);
    const audit = await readAudit();
    expect(audit).toMatchObject([{
      actorUserId: '0199f0a0-0000-7000-8000-000000000001', action: 'import.discard-stale', entityId: 'stale-parse',
      after: { status: 'discarded', revision: 4 },
    }]);

    await run();
    expect(await readBatches()).toEqual(batches);
    expect(await readAudit()).toEqual(audit);
    expect(await files.read(file.sha256)).toEqual(bytes);
  } finally {
    vi.useRealTimers();
    await close();
    await rm(uploadDir, { recursive: true });
  }
});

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
