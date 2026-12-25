import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { devAuth } from '@sw/auth';
import {
  BatchViewSchema, OrderLineDetailSchema, OrderLineListSchema, ReceiptViewSchema, ScheduleViewSchema,
  ShipmentViewSchema, StuckDashboardSchema, TodayPageResponseSchema, WeeklyReportDetailSchema, WeeklyReportSchema,
} from '@sw/contracts';
import { createDb, migrate, seed, userDirectory } from '@sw/persistence';
import { FixedClock } from '../../../packages/testkit/src/index.js';
import { composeFollowUp, followUpAttachmentMaxBytes } from '../src/composition/follow-up.js';
import { composePerformance } from '../src/composition/performance.js';
import { composePlan } from '../src/composition/plan.js';
import { composeReporting } from '../src/composition/reporting.js';
import { composeToday } from '../src/composition/today.js';
import { buildHttpApp, type HttpApp } from '../src/http/app.js';
import { registerFollowUpRoutes } from '../src/http/follow-up/routes.js';
import { registerPerformanceRoutes } from '../src/http/performance/routes.js';
import { registerPlanRoutes } from '../src/http/plan/routes.js';
import { registerReportingRoutes } from '../src/http/reporting/routes.js';
import { registerTodayRoutes } from '../src/http/today/routes.js';
import { loginAs } from './helpers/server.js';

const BUYER = '0199f0a0-0000-7000-8000-000000000002';
const WAREHOUSE = '0199f0a0-0000-7000-8000-000000000010';
const WEEK_START = '2026-10-12';
const WEEK_END = '2026-10-18';
const TODAY = '2026-10-15';
const MOVED_DATE = '2026-10-20';
const REPORTS = '/api/v1/reports/weekly';
const PERIOD = `from=${WEEK_START}&to=${WEEK_END}`;
const PARTIAL = 'partially_received';

it('同一履约批次的有效发收与当前逾期贯通今日、进度、看板和冻结周报', async () => {
  const { app, clock, close } = await open();
  try {
    const buyer = requestAs(app, await loginAs(app, 'buyer'));
    const manager = requestAs(app, await loginAs(app, 'manager'));
    const { line } = OrderLineDetailSchema.parse(await buyer.post('/api/v1/lines', {
      lane: 'finished', nameRaw: '合成交付样品', qtyOrdered: 150, unit: '件', receiverPartyId: WAREHOUSE, buyerUserId: BUYER,
    }));
    const batchUrl = `/api/v1/lines/${line.id}/batches`;
    const active = BatchViewSchema.parse(await buyer.post(batchUrl, {
      plannedQty: 100, receiverPartyId: WAREHOUSE, dateBuyerConfirmed: WEEK_START,
    }));
    const cancelled = BatchViewSchema.parse(await buyer.post(batchUrl, {
      plannedQty: 50, receiverPartyId: WAREHOUSE, dateBuyerConfirmed: '2026-10-13',
    }));
    const activeUrl = `/api/v1/batches/${active.id}`;
    const shipped = { kind: 'verified', unit: '件', evidence: '合成交运单' };
    const received = { kind: 'received', unit: '件', disposition: 'normal', evidence: '合成签收单' };
    await buyer.post(`${activeUrl}/shipments`, { qty: 70, shippedOn: '2026-10-13', fulfillment: shipped });
    await buyer.post(`${activeUrl}/receipts`, { qty: 30, receivedOn: '2026-10-14', category: 'finished', fulfillment: received });
    const extraShipment = ShipmentViewSchema.parse(await buyer.post(`${activeUrl}/shipments`, {
      qty: 10, shippedOn: TODAY, fulfillment: { ...shipped, evidence: '合成误登记交运单' },
    }));
    const extraReceipt = ReceiptViewSchema.parse(await buyer.post(`${activeUrl}/receipts`, {
      qty: 5, receivedOn: TODAY, category: 'finished', fulfillment: { ...received, evidence: '合成误登记签收单' },
    }));

    const before = await readLive({ buyer, manager });
    const initial = WeeklyReportSchema.parse(await manager.post(REPORTS, { weekStart: WEEK_START }));
    expectLive(before, {
      lineId: line.id, batchId: active.id, due: WEEK_START, firstDue: WEEK_START, overdueDays: 3,
      unshippedQty: 20, inTransitQty: 45, receivedQty: 35, receiptDates: ['2026-10-14', TODAY],
      openBatchIds: [active.id, cancelled.id], overdueCount: 2,
    });
    expect(initial.data.overview).toMatchObject({
      dueBatches: { value: 2 }, onTime: { value: { rate: 0, n: 2 } }, overdue: { value: 2 },
    });
    expect(initial.data.risks.map(({ batchId, overdueDays }) => ({ batchId, overdueDays }))).toEqual([
      { batchId: active.id, overdueDays: 3 }, { batchId: cancelled.id, overdueDays: 2 },
    ]);
    expect(initial.data.dueNextWeek).toEqual([]);

    clock.advance(11);
    await buyer.post(`/api/v1/receipts/${extraReceipt.id}/void`, { reason: '签收误记' });
    await buyer.post(`/api/v1/shipments/${extraShipment.id}/void`, { reason: '交运误记' });
    await buyer.post(`/api/v1/batches/${cancelled.id}/cancel`, { reason: '取消剩余交付' });
    await buyer.patch(activeUrl, { dateBuyerConfirmed: MOVED_DATE, reason: '确认改期到下周' });

    const after = await readLive({ buyer, manager });
    const current = WeeklyReportSchema.parse(await manager.post(REPORTS, { weekStart: WEEK_START }));
    expectLive(after, {
      lineId: line.id, batchId: active.id, due: MOVED_DATE, firstDue: WEEK_START, overdueDays: null,
      unshippedQty: 30, inTransitQty: 40, receivedQty: 30, receiptDates: ['2026-10-14'],
      openBatchIds: [active.id], overdueCount: 0,
    });
    expect(current.data.overview).toMatchObject({
      dueBatches: { value: 1 }, onTime: { value: { rate: 0, n: 1 } }, overdue: { value: 0 },
    });
    expect(current.data.risks).toEqual([]);
    expect(current.data.dueNextWeek).toEqual([{ batchId: active.id, dueDate: MOVED_DATE, nameRaw: line.nameRaw }]);

    const frozen = WeeklyReportDetailSchema.parse(await manager.get(`${REPORTS}/${initial.id}`));
    expect(frozen.supersededBy).toBe(current.id);
    expect(frozen.data).toEqual(initial.data);
  } finally {
    await close();
  }
});

async function readLive({ buyer, manager }: { readonly buyer: Request; readonly manager: Request }) {
  const [today, lines, schedule, dashboard] = await Promise.all([
    buyer.get('/api/v1/today?scope=mine&page=1&pageSize=50'),
    buyer.get('/api/v1/lines?lane=finished&store=all&page=1&pageSize=200&deliveryWorkspace=true&includeDeliveryRequirements=true&buyer=me'),
    buyer.get(`/api/v1/plan/schedule?${PERIOD}&store=all&includeDelivery=true`),
    manager.get(`/api/v1/dashboard/stuck?${PERIOD}&lane=finished`),
  ]);
  return {
    today: TodayPageResponseSchema.parse(today), lines: OrderLineListSchema.parse(lines),
    schedule: ScheduleViewSchema.parse(schedule), dashboard: StuckDashboardSchema.parse(dashboard),
  };
}

function expectLive({ today, lines, schedule, dashboard }: Awaited<ReturnType<typeof readLive>>, state: {
  readonly lineId: string; readonly batchId: string; readonly due: string; readonly firstDue: string;
  readonly overdueDays: number | null; readonly receiptDates: readonly string[];
  readonly unshippedQty: number; readonly inTransitQty: number; readonly receivedQty: number;
  readonly openBatchIds: readonly string[]; readonly overdueCount: number;
}) {
  const { lineId, batchId, due, firstDue, overdueDays, openBatchIds, overdueCount, unshippedQty, inTransitQty, receivedQty } = state;
  const fulfillment = { unit: '件', unshippedQty, inTransitQty, receivedQty, reviewCount: 0 };
  expect(today.asOf).toBe(TODAY);
  expect(today.counts.overdue).toBe(overdueCount);
  expect(today.items.filter((item) => item.subject === 'batch').map((item) => item.refs.batchId).sort()).toEqual([...openBatchIds].sort());
  const action = today.items.find((item) => item.refs.batchId === batchId);
  expect(action).toMatchObject({
    overdueDays, waitingOn: { kind: 'supplier' },
    batch: { status: PARTIAL, dateBuyerConfirmed: due, firstConfirmedDate: firstDue, fulfillment },
  });
  expect(action?.reasons.includes('overdue')).toBe(overdueDays !== null);
  expect(today.arrivalMemos).toEqual([expect.objectContaining({
    batchId, confirmedDate: due, status: overdueDays === null ? 'in_transit' : 'overdue', unit: '件', inTransitQty, receivedQty,
  })]);
  expect(lines.items.find((item) => item.id === lineId)).toMatchObject({
    stage: PARTIAL, receivedQty, nextDue: { batchId, dateBuyerConfirmed: due, overdueDays },
  });
  expect(schedule.deliveryBatches?.map((batch) => batch.id).sort()).toEqual([...openBatchIds].sort());
  expect(schedule.deliveryBatches?.find((batch) => batch.id === batchId)).toMatchObject({
    orderLineId: lineId, status: PARTIAL, confirmed: due, firstConfirmed: firstDue, receiptDates: state.receiptDates,
    fulfillment: { unit: '件', unshippedQty, receivedQty, reviewCount: 0 },
  });
  expect(dashboard.items.map((item) => item.batchId).sort()).toEqual([...openBatchIds].sort());
  expect(dashboard.kpis).toMatchObject({ openBatches: openBatchIds.length, overdue: overdueCount });
  expect(dashboard.items.find((item) => item.batchId === batchId)).toMatchObject({
    orderLineId: lineId, stage: PARTIAL, dateBuyerConfirmed: due, waitingOn: { kind: 'supplier' }, fulfillment,
  });
}

type Request = ReturnType<typeof requestAs>;

function requestAs(app: HttpApp, cookie: string) {
  const request = async (url: string, options?: { method: 'POST' | 'PATCH'; payload: Record<string, unknown> }): Promise<unknown> => {
    const response = await app.inject({ url, headers: { cookie }, ...options });
    expect(response.statusCode, `${options?.method ?? 'GET'} ${url}: ${response.body}`).toBe(200);
    return response.json();
  };
  return {
    get: (url: string) => request(url),
    post: (url: string, payload: Record<string, unknown>) => request(url, { method: 'POST', payload }),
    patch: (url: string, payload: Record<string, unknown>) => request(url, { method: 'PATCH', payload }),
  };
}

async function open() {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seed(handle.exec);
  const uploadDir = await mkdtemp(path.join(tmpdir(), 'sw-fulfillment-consistency-'));
  const clock = new FixedClock(`${TODAY}T04:00:00.000Z`);
  const common = { db: handle.db, timeZone: 'Asia/Shanghai', clock };
  const secret = '0123456789abcdef0123456789abcdef';
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'dev-code', secret }),
    register: (server) => {
      registerFollowUpRoutes({ app: server, api: composeFollowUp({ ...common, uploadDir }), attachmentMaxBytes: followUpAttachmentMaxBytes() });
      registerTodayRoutes(server, composeToday(common));
      registerPlanRoutes(server, composePlan(common));
      registerPerformanceRoutes(server, composePerformance(common));
      registerReportingRoutes(server, composeReporting({ ...common, secret }));
    },
  });
  return {
    app, clock,
    close: async () => {
      await app.close();
      await handle.close();
      await rm(uploadDir, { recursive: true });
    },
  };
}
