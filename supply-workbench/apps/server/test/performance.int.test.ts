import { expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { devAuth } from '@sw/auth';
import { StuckDashboardSchema } from '@sw/contracts';
import { createDb, migrate, schema, seed, userDirectory, type AppDatabase } from '@sw/persistence';
import { composePerformance } from '../src/composition/performance.js';
import { buildHttpApp } from '../src/http/app.js';
import { registerPerformanceRoutes } from '../src/http/performance/routes.js';
import { insertSample } from './helpers/kpi-sample.js';
import { loginAs } from './helpers/server.js';
import { FixedClock } from '../../../packages/testkit/src/index.js';
import type { FastifyInstance } from 'fastify';

const at = '2026-10-12T00:00:00.000Z';
const from = '2026-10-01';
const to = '2026-10-31';
const query = `from=${from}&to=${to}`;

it('D04 手算样例写进库后，三个看板接口与期望一致', async () => {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seed(handle.exec);
  const uploadDir = await mkdtemp(path.join(tmpdir(), 'sw-perf-'));
  await insertSample(handle.db);
  const app = await performanceApp(handle.db);
  const cookie = await loginAs(app, 'manager');
  const stuck = await app.inject({ method: 'GET', url: `/api/v1/dashboard/stuck?${query}`, headers: { cookie } });
  const suppliers = await app.inject({ method: 'GET', url: `/api/v1/dashboard/suppliers?${query}`, headers: { cookie } });
  const buyers = await app.inject({ method: 'GET', url: `/api/v1/dashboard/buyers?${query}`, headers: { cookie } });
  expect(stuck.statusCode).toBe(200);
  expect(stuck.json().kpis).toMatchObject({ openBatches: 6, overdue: 2, awaitingDate: 0, shippedNotReceived: 0 });
  expect(stuck.json().distribution.find((row: { stage: string }) => row.stage === 'confirmed').buckets).toMatchObject({ '8-14': 1, '15+': 1 });
  expect(suppliers.json().rows[0]).toMatchObject({ displayName: '宜侬', dueBatches: { numerator: 10 }, onTime: { numerator: 2, denominator: 8 } });
  const supplier = suppliers.json().rows[0];
  const supplierOverdue = await readStuck(app, { cookie, filters: `&card=overdue&supplierPartyId=${supplier.partyId}` });
  expect(supplierOverdue.total).toBe(supplier.overdueNow.numerator);
  expect((await readStuck(app, { cookie, filters: '&card=overdue&supplierPartyId=unmatched' })).total).toBe(0);
  const week = '2026-10-05';
  const detailQuery = new URLSearchParams({ from: week, to: '2026-10-11', lane: 'finished', partyId: supplier.partyId });
  const detail = await app.inject({ url: `/api/v1/dashboard/suppliers?${detailQuery}`, headers: { cookie } });
  const weekPoint = supplier.weekly.find((point: { weekStart: string }) => point.weekStart === week);
  expect(detail.statusCode).toBe(200);
  expect(detail.json().detail).toHaveLength(weekPoint.n);
  expect(detail.json().detail.filter((batch: { onTime: boolean }) => batch.onTime)).toHaveLength(Math.round(weekPoint.n * weekPoint.rate));
  expect(buyers.json().rows[0]).toMatchObject({ buyer: { id: 'buyer-1' }, openLines: 1, openBatches: 6, followUpsInPeriod: 1 });
  const buyerCookie = await loginAs(app, 'buyer');
  const forbidden = await app.inject({ method: 'GET', url: `/api/v1/dashboard/stuck?${query}`, headers: { cookie: buyerCookie } });
  expect(forbidden.statusCode).toBe(403);
  expect(forbidden.json().error.code).toBe('FORBIDDEN');
  await app.close();
  await handle.close();
  await rm(uploadDir, { recursive: true });
});

it('卡点通过真实接口筛选全部 201 批，并能翻到最后一页', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle.exec);
    await insertSample(handle.db);
    const older = Array.from({ length: 194 }, (_, index) => ({
      id: `older-${String(index).padStart(3, '0')}`,
      status: 'confirmed',
      statusChangedAt: '2026-09-01T00:00:00.000Z',
      dateBuyerConfirmed: '2026-10-20',
    }));
    const pending = { id: 'zz-latest-pending', status: 'awaiting_date', statusChangedAt: at, dateBuyerConfirmed: null };
    await handle.db.insert(schema.deliveryBatches).values([...older, pending].map((batch, index) => ({
      ...batch, createdAt: at, updatedAt: at, orderLineId: 'line-1', seq: index + 10,
      plannedQty: '1', receiverPartyId: 'warehouse', origin: 'manual',
    })));
    const app = await performanceApp(handle.db);
    try {
      const cookie = await loginAs(app, 'manager');
      const getStuck = (filters: string) => readStuck(app, { cookie, filters });
      const first = await getStuck('&lane=finished');
      const last = await getStuck('&lane=finished&page=5');
      expect(first).toMatchObject({ asOf: '2026-10-12', page: 1, pageSize: 50, total: 201 });
      expect(first.items).toHaveLength(50);
      expect(first.items.slice(0, 2)).toMatchObject([
        { batchId: 'older-000', batchSeq: 10, orderLineId: 'line-1', poRaw: 'PO1', nameRaw: '面膜', dateBuyerConfirmed: '2026-10-20' },
        { batchId: 'older-001', batchSeq: 11, orderLineId: 'line-1', poRaw: 'PO1', nameRaw: '面膜', dateBuyerConfirmed: '2026-10-20' },
      ]);
      expect(last.items.map((item) => item.batchId)).toEqual(['zz-latest-pending']);
      expect(last).toMatchObject({ page: 5, total: 201 });
      const middle = await Promise.all([2, 3, 4].map((page) => getStuck(`&lane=finished&page=${page}`)));
      expect(new Set([first, ...middle, last].flatMap((page) => page.items.map((item) => item.batchId))).size).toBe(201);
      expect((await getStuck('&lane=finished&page=900')).page).toBe(5);

      const drill = await getStuck('&lane=finished&stage=awaiting_date&bucket=0-3&cause=missing_date');
      expect(drill).toMatchObject({
        total: 1,
        kpis: { openBatches: 201, awaitingDate: 1 },
        causeCounts: { missing_date: 1 },
      });
      expect(drill.items.map((item) => item.batchId)).toEqual(['zz-latest-pending']);
      expect(drill.distribution).toEqual(first.distribution);

      const overdue = await getStuck('&lane=finished&card=overdue');
      expect(overdue.total).toBe(first.kpis.overdue);
      expect(overdue.items.map((item) => item.batchId)).toEqual(['overdue', 'first-set']);
      expect((await getStuck('&lane=material&card=overdue')).total).toBe(0);

      const invalid = await app.inject({ method: 'GET', url: `/api/v1/dashboard/stuck?${query}&page=0`, headers: { cookie } });
      expect(invalid.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  } finally {
    await handle.close();
  }
});

it('已发待收计数和卡片下钻包含部分收货，并排除零在途及数量待核的批次', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle.exec);
    await insertSample(handle.db);
    await handle.exec(`
      insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id, status, status_changed_at, origin)
      values ('pending', '${at}', '${at}', 'line-1', 20, 600, '件', 'warehouse', 'partially_received', '${at}', 'manual'),
        ('no-transit', '${at}', '${at}', 'line-1', 21, 600, '件', 'warehouse', 'partially_received', '${at}', 'manual'),
        ('legacy', '${at}', '${at}', 'line-1', 22, 600, '件', 'warehouse', 'shipped', '${at}', 'manual');
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
      values ('pending-shipped', '${at}', '${at}', 'pending', 600, '2026-10-10', 'manual', 'buyer-1', '{"kind":"verified","unit":"件","evidence":"合成出货单","reviewReason":null}'),
        ('no-transit-shipped', '${at}', '${at}', 'no-transit', 400, '2026-10-10', 'manual', 'buyer-1', '{"kind":"verified","unit":"件","evidence":"合成出货单","reviewReason":null}'),
        ('legacy-shipped', '${at}', '${at}', 'legacy', 600, '2026-10-10', 'manual', 'buyer-1', null);
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      values ('pending-received', '${at}', '${at}', 'pending', 200, '2026-10-11', 'normal', 'manual', 'buyer-1', '{"kind":"received","unit":"件","evidence":"合成收货单","disposition":"normal","reviewReason":null}'),
        ('no-transit-received', '${at}', '${at}', 'no-transit', 400, '2026-10-11', 'normal', 'manual', 'buyer-1', '{"kind":"received","unit":"件","evidence":"合成收货单","disposition":"normal","reviewReason":null}');
    `);
    const app = await performanceApp(handle.db);
    try {
      const cookie = await loginAs(app, 'manager');
      const summary = await readStuck(app, { cookie, filters: '&lane=finished' });
      const pending = await readStuck(app, { cookie, filters: '&lane=finished&card=in_transit' });
      expect(summary.kpis.shippedNotReceived).toBe(1);
      expect(pending.total).toBe(1);
      expect(pending.items).toMatchObject([{ batchId: 'pending', fulfillment: { inTransitQty: 400 } }]);
      const stage = await readStuck(app, { cookie, filters: '&lane=finished&stage=shipped' });
      expect(stage.items.map(({ batchId }) => batchId)).toEqual(['legacy']);
    } finally {
      await app.close();
    }
  } finally {
    await handle.close();
  }
});

async function readStuck(app: FastifyInstance, { cookie, filters }: { readonly cookie: string; readonly filters: string }) {
  const response = await app.inject({ method: 'GET', url: `/api/v1/dashboard/stuck?${query}${filters}`, headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return StuckDashboardSchema.parse(response.json());
}

function performanceApp(db: AppDatabase) {
  const api = composePerformance({ db, timeZone: 'Asia/Shanghai', clock: new FixedClock(at) });
  return buildHttpApp({
    auth: devAuth({ directory: userDirectory(db), accessCode: 'dev-code', secret: '0123456789abcdef0123456789abcdef' }),
    register: (server) => registerPerformanceRoutes(server, api),
  });
}
