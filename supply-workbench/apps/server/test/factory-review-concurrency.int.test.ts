import { FactoryReportRowViewSchema, OrderLineDetailSchema, listResponseSchema } from '@sw/contracts';
import { expect, it } from 'vitest';
import { SHEETS } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { must, openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';
import { loginAs } from './helpers/server.js';

const factoryLock = 'supply.follow-up.factory-snapshot:';
const onlyNativePostgres = it.skipIf(process.env.CG03_TEST_DATABASE_URL === undefined);

onlyNativePostgres('同一厂报原行的两个并发审核只保留一条决定和采购来源', async () => {
  const opened = await openReview();
  try {
    const { api, app, handle, factoryId, reviewer, admin } = opened;
    const left = await order(opened, '审核并发目标甲');
    const right = await order(opened, '审核并发目标乙');
    const report = await publish(opened, 10);
    const row = must((await queue(opened, report.id)).items[0]);
    expect(row.rowNo).toBe(2);
    const commands = [
      { orderLineId: left, cookie: reviewer, reason: '审核员确认目标甲' },
      { orderLineId: right, cookie: admin, reason: '管理员确认目标乙' },
    ];
    const replies = await simultaneous({ handle, factoryId,
      run: () => Promise.all(commands.map(({ cookie, ...decision }) => app.inject({
        method: 'POST', url: linkPath(row.id), headers: { cookie }, payload: decision,
      }))),
    });
    const decisions = await audit(opened, row.id);
    expect(replies.map(({ statusCode }) => statusCode).sort(), `厂报审核记录数 ${decisions.length}`).toEqual([200, 409]);
    const winner = must(commands[replies.findIndex(({ statusCode }) => statusCode === 200)]);
    const loser = must(commands.find(({ orderLineId }) => orderLineId !== winner.orderLineId));
    const conflict = must(replies.find(({ statusCode }) => statusCode === 409));
    expect(conflict.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'factory_review_row_changed' } } });
    expect((await queue(opened, report.id)).page.total).toBe(0);
    expect((await api.detail(winner.orderLineId)).factoryReports.inTransit).toMatchObject([
      { id: row.id, importBatchId: report.id, rowNo: 2, linkedOrderLineId: winner.orderLineId, linkStatus: 'manual' },
    ]);
    expect((await api.detail(loser.orderLineId)).factoryReports.inTransit).toEqual([]);
    expect(decisions).toEqual([expect.objectContaining({
      action: 'factory-row.link', before: expect.objectContaining({ linkStatus: 'unlinked' }),
      after: expect.objectContaining({ reason: winner.reason, linkedOrderLineId: winner.orderLineId, importBatchId: report.id, rowNo: 2 }),
    })]);
    const stale = await app.inject({ method: 'POST', url: linkPath(row.id), headers: { cookie: loser.cookie },
      payload: { orderLineId: loser.orderLineId, reason: '从旧待审页面再次提交', reviewScope: 'pending' } });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(await audit(opened, row.id)).toHaveLength(1);
  } finally {
    await opened.close();
  }
});

it('新周报发布后旧待审行不能提交，当前周报仍可挂接且保留旧回执', async () => {
  const opened = await openReview();
  try {
    const { app, api, reviewer } = opened;
    const target = await order(opened, '周报换版审核目标');
    const old = await publish(opened, 10);
    const oldRow = must((await queue(opened, old.id)).items[0]);
    const current = await publish(opened, 20);
    const currentRow = must((await queue(opened, current.id)).items[0]);
    expect((await queue(opened, old.id)).page.total).toBe(0);
    const link = (rowId: string) => app.inject({ method: 'POST', url: linkPath(rowId), headers: { cookie: reviewer },
      payload: { orderLineId: target, reason: '核对厂报和订单', reviewScope: 'pending' } });
    const obsolete = await link(oldRow.id);
    expect(obsolete.statusCode, obsolete.body).toBe(409);
    expect(obsolete.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'factory_review_batch_replaced' } } });
    expect(await audit(opened, oldRow.id)).toEqual([]);
    expect((await api.detail(target)).factoryReports.inTransit).toEqual([]);
    expect((await queue(opened, current.id)).page.total).toBe(1);
    const approved = await link(currentRow.id);
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await api.detail(target)).factoryReports.inTransit).toMatchObject([{ id: currentRow.id, importBatchId: current.id, rowNo: 2 }]);
    const original = await app.inject({ url: '/api/v1/imports/' + old.id, headers: { cookie: api.cookie } });
    expect(original.statusCode, original.body).toBe(200);
    expect(original.json().status).toBe('committed');
  } finally {
    await opened.close();
  }
});

async function openReview() {
  const opened = await openProcurementImport();
  try {
    const { app, handle } = opened;
    const api = await procurementImportClient(app, handle);
    const reviewer = await loginAs(app, 'reviewer');
    const admin = await loginAs(app, 'admin');
    const factory = await app.inject({ method: 'POST', url: '/api/v1/parties', headers: { cookie: admin },
      payload: { displayName: '合成并发审核工厂', isSupplier: false, isFactory: true } });
    expect(factory.statusCode, factory.body).toBe(200);
    return { ...opened, api, reviewer, admin, factoryId: factory.json<{ id: string }>().id };
  } catch (error) {
    await opened.close();
    throw error;
  }
}

type Review = Awaited<ReturnType<typeof openReview>>;

async function order({ app, api }: Review, nameRaw: string) {
  const response = await app.inject({ method: 'POST', url: '/api/v1/lines', headers: { cookie: api.cookie },
    payload: { lane: 'material', nameRaw, qtyOrdered: 100, receiverPartyId: '0199f0a0-0000-7000-8000-000000000010' } });
  expect(response.statusCode, response.body).toBe(200);
  return OrderLineDetailSchema.parse(response.json()).line.id;
}

async function publish({ api, factoryId }: Review, delivered: number) {
  const bytes = write({ sheets: [SHEETS.inTransit, SHEETS.shipment, SHEETS.stock].map((sheet) => ({
    name: sheet.title,
    rows: [sheet.columns.map(({ name }) => name),
      ...(sheet === SHEETS.inTransit ? [['PO20261104000201', '合成待审厂报', '', '6975853662700', '2026-11-04', 100, delivered, 0, 100 - delivered, '否', '70007018']] : [])],
  })) });
  const batch = await api.uploadFactory({ name: '合成审核厂报.xlsx', bytes: Buffer.from(bytes), factoryPartyId: factoryId });
  const committed = await api.commit(batch);
  expect(committed.statusCode, committed.body).toBe(200);
  return batch;
}

async function queue({ app, reviewer }: Review, batchId: string) {
  const response = await app.inject({ url: '/api/v1/factory-reports/unlinked?importBatchId=' + batchId, headers: { cookie: reviewer } });
  expect(response.statusCode, response.body).toBe(200);
  return listResponseSchema(FactoryReportRowViewSchema).parse(response.json());
}

async function audit({ app, admin }: Review, rowId: string) {
  const response = await app.inject({ url: '/api/v1/audit?entityId=' + encodeURIComponent(rowId), headers: { cookie: admin } });
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ items: readonly unknown[] }>().items;
}

function linkPath(rowId: string): string {
  return '/api/v1/factory-reports/in-transit/' + encodeURIComponent(rowId) + '/link';
}

async function simultaneous<T>({ handle, factoryId, run }: {
  readonly handle: Review['handle']; readonly factoryId: string; readonly run: () => Promise<T>;
}): Promise<T> {
  const session = await handle.session();
  let pending: Promise<T> | undefined;
  try {
    expect(factoryId).toMatch(/^[a-f0-9-]+$/u);
    await session.exec('begin');
    await session.exec(`select pg_advisory_xact_lock(hashtextextended('${factoryLock}${factoryId}', 0))`);
    pending = run();
    void pending.catch(() => undefined);
    await expect.poll(() => handle.exec(`
      select count(*)::int as waiting from pg_stat_activity where datname = current_database()
      and wait_event = 'advisory' and query like '%pg_advisory_xact_lock_shared%'
    `)).toMatchObject({ rows: [{ waiting: 2 }] });
  } finally {
    await session.exec('rollback');
    session.release();
  }
  return must(pending);
}
