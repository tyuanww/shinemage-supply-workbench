import { BatchViewSchema, DeliveryRiskPageSchema, OrderLineIdSchema } from '@sw/contracts';
import { directorBrands, planUnitOfWork } from '@sw/persistence';
import { expect, it } from 'vitest';
import { loginAs } from './helpers/server.js';
import { createLine, lineIdOf, open, RECEIVER } from './helpers/today.js';

const BUYER = '0199f0a0-0000-7000-8000-000000000002';
const PEER = '0199f0a0-0000-7000-8000-000000000003';
const riskPath = '/api/v1/today/risk';

it('交期风险按开放批次筛选，普通采购只读本人的风险', async () => {
  const context = await open();
  try {
    const { app } = context;
    const admin = await loginAs(app, 'admin');
    const buyer = await loginAs(app, 'buyer');
    const manager = await loginAs(app, 'manager');
    const firstBuyerLine = await createLine({ app, cookie: admin, buyerUserId: BUYER });
    const secondBuyerLine = await createLine({ app, cookie: admin, buyerUserId: PEER });
    const mine = await createRiskBatch({ app, cookie: admin, lineId: firstBuyerLine });
    const peer = await createRiskBatch({ app, cookie: admin, lineId: secondBuyerLine });
    expect((await app.inject({ url: riskPath })).statusCode).toBe(401);
    expect((await app.inject({ url: riskPath + '?store=unknown', headers: { cookie: manager } })).statusCode).toBe(400);

    const buyerRisk = await app.inject({ url: riskPath + '?store=all', headers: { cookie: buyer } });
    expect(buyerRisk.statusCode).toBe(200);
    const minePage = DeliveryRiskPageSchema.parse(buyerRisk.json());
    expect(minePage.items.map(({ batchId }) => batchId)).toEqual([mine]);

    const managerRisk = await app.inject({ url: riskPath + '?reason=late&store=unassigned', headers: { cookie: manager } });
    expect(managerRisk.statusCode).toBe(200);
    const managerPage = DeliveryRiskPageSchema.parse(managerRisk.json());
    expect(managerPage.items.map(({ batchId }) => batchId)).toEqual(expect.arrayContaining([mine, peer]));
    expect(managerPage.items.find(({ batchId }) => batchId === mine)?.reasons).toEqual(['overdue', 'late']);

    const otherStore = await app.inject({ url: riskPath + '?store=dafuyan', headers: { cookie: manager } });
    expect(otherStore.statusCode).toBe(200);
    expect(DeliveryRiskPageSchema.parse(otherStore.json()).items).toEqual([]);
  } finally {
    await context.close();
  }
});

async function createRiskBatch({ app, cookie, lineId }: {
  readonly app: Awaited<ReturnType<typeof open>>['app']; readonly cookie: string; readonly lineId: string;
}) {
  const response = await app.inject({
    method: 'POST', url: `/api/v1/lines/${lineId}/batches`, headers: { cookie },
    payload: { plannedQty: 10, receiverPartyId: RECEIVER, dateBuyerConfirmed: '2099-01-05', dateFactoryRequired: '2099-01-02' },
  });
  expect(response.statusCode).toBe(200);
  return BatchViewSchema.parse(response.json()).id;
}

it('交期风险沿用首页按全部品牌判定的店铺归属', async () => {
  const context = await open();
  try {
    const { app, handle, exec } = context;
    const admin = await loginAs(app, 'admin');
    const cookie = await loginAs(app, 'manager');
    const scene = await brandScene({ app, cookie: admin });
    const { lines, batches } = scene;
    await exec(brandEvidence(lines));

    const members = await directorBrands(handle.db);
    expect(members).toContainEqual({ lineId: lines.mixed, brand: null });
    expect(members).toContainEqual({ lineId: lines.third, brand: '合成第三品牌' });
    expect(members.filter(({ lineId }) => lineId === lines.shared).map(({ brand }) => brand))
      .toEqual(expect.arrayContaining([null, '达肤妍', '合成第三品牌']));
    const unassigned = await scopeRisk({ app, cookie, store: 'unassigned' });
    expect(new Set(unassigned)).toEqual(new Set([batches.mixed, batches.shared]));
    const dafuyan = await scopeRisk({ app, cookie, store: 'dafuyan' });
    expect(new Set(dafuyan)).toEqual(new Set([batches.known, batches.shared]));
    expect(await scopeRisk({ app, cookie, store: 'all' })).toEqual(expect.arrayContaining([batches.third, batches.thirdMaterial]));
    await checkScopedDetails({ app, cookie, lines });
    await checkScopedSchedule({ db: handle.db, lines });
  } finally {
    await context.close();
  }
});

async function scopeRisk({ app, cookie, store }: {
  readonly app: Awaited<ReturnType<typeof open>>['app']; readonly cookie: string; readonly store: string;
}) {
  const response = await app.inject({ url: riskPath + '?' + new URLSearchParams({ store }), headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return DeliveryRiskPageSchema.parse(response.json()).items.map(({ batchId }) => batchId);
}

type Lines = { readonly known: string; readonly mixed: string; readonly third: string; readonly shared: string; readonly thirdMaterial: string };
type App = Awaited<ReturnType<typeof open>>['app'];

async function brandScene({ app, cookie }: { readonly app: App; readonly cookie: string }) {
  const known = await createLine({ app, cookie, buyerUserId: BUYER });
  const mixed = await createLine({ app, cookie, buyerUserId: BUYER });
  const third = await createLine({ app, cookie, buyerUserId: BUYER });
  const shared = await brandMaterial({ app, cookie, nameRaw: '共用合成包材' });
  const thirdMaterial = await brandMaterial({ app, cookie, nameRaw: '第三品牌包材' });
  const lines: Lines = { known, mixed, third, shared, thirdMaterial };
  const batches = {
    known: await createRiskBatch({ app, cookie, lineId: known }),
    mixed: await createRiskBatch({ app, cookie, lineId: mixed }),
    third: await createRiskBatch({ app, cookie, lineId: third }),
    shared: await createRiskBatch({ app, cookie, lineId: shared }),
    thirdMaterial: await createRiskBatch({ app, cookie, lineId: thirdMaterial }),
  };
  return { lines, batches };
}

async function brandMaterial({ app, cookie, nameRaw }: { readonly app: App; readonly cookie: string; readonly nameRaw: string }) {
  const created = await app.inject({ method: 'POST', url: '/api/v1/lines', headers: { cookie },
    payload: { lane: 'material', nameRaw, qtyOrdered: 10, unit: '件', receiverPartyId: RECEIVER, buyerUserId: BUYER } });
  expect(created.statusCode).toBe(200);
  return lineIdOf(created.json());
}

async function checkScopedDetails({ app, cookie, lines }: { readonly app: App; readonly cookie: string; readonly lines: Lines }) {
  const list = await app.inject({ url: '/api/v1/lines?store=dafuyan', headers: { cookie } });
  expect(list.statusCode).toBe(200);
  const { items }: { items: readonly { readonly id: string }[] } = list.json();
  expect(new Set(items.map(({ id }) => id))).toEqual(new Set([lines.known, lines.shared]));
  const all = await app.inject({ url: '/api/v1/lines?store=all', headers: { cookie } });
  expect(all.statusCode).toBe(200);
  expect(all.json().items).toContainEqual(expect.objectContaining({
    id: lines.third, storeProgress: expect.objectContaining({ otherBrand: '合成第三品牌' }),
  }));
  for (const [line, query, status] of [
    [lines.mixed, '?store=unassigned', 200], [lines.mixed, '?store=dafuyan', 404],
    [lines.third, '?store=unassigned', 404], [lines.third, '', 200],
    [lines.thirdMaterial, '?store=unassigned', 404], [lines.thirdMaterial, '', 200],
    [lines.shared, '?store=dafuyan', 200], [lines.shared, '?store=unassigned', 200],
  ] as const) {
    const response = await app.inject({ url: `/api/v1/lines/${line}${query}`, headers: { cookie } });
    expect(response.statusCode).toBe(status);
  }
}

async function checkScopedSchedule({ db, lines }: { readonly db: Awaited<ReturnType<typeof open>>['handle']['db']; readonly lines: Lines }) {
  const plan = planUnitOfWork(db);
  await expect(plan.run((tx) => tx.procurementDates({ orderLineId: OrderLineIdSchema.parse(lines.mixed), store: 'unassigned' })))
    .resolves.toMatchObject({ buyerUserId: BUYER });
  await expect(plan.run((tx) => tx.procurementDates({ orderLineId: OrderLineIdSchema.parse(lines.mixed), store: 'dafuyan' })))
    .rejects.toMatchObject({ code: 'NOT_FOUND' });
  await expect(plan.run((tx) => tx.procurementDates({ orderLineId: OrderLineIdSchema.parse(lines.third), store: 'all' })))
    .resolves.toMatchObject({ buyerUserId: BUYER });
}

function brandEvidence({ known, mixed, third, shared, thirdMaterial }: Lines) {
  return `
    insert into import_batches (id, created_at, updated_at, file_id, template, status, source_key, file_meta, stats, decisions, created_by, committed_at)
    values ('risk-brand-import', now(), now(), 'risk-brand-file', 'po-master-v1', 'committed', 'risk-brand-source',
      '{}', '{}', '{}', '${BUYER}', now());
    insert into procurement_observations (import_batch_id, sheet_name, row_no, finished_line_ids, material_line_id, reasons, fact)
    values ('risk-brand-import', '达肤妍项目进度表', 2, array['${mixed}'], null, array[]::text[], '{}'),
      ('risk-brand-import', '合成第三品牌项目进度表', 2, array['${mixed}'], '${shared}', array[]::text[], '{}'),
      ('risk-brand-import', '合成第三品牌项目进度表', 3, array['${third}'], '${shared}', array[]::text[], '{}'),
      ('risk-brand-import', '达肤妍项目进度表', 3, array['${known}'], '${shared}', array[]::text[], '{}'),
      ('risk-brand-import', '合成第三品牌项目进度表', 4, array['${third}'], '${thirdMaterial}', array[]::text[], '{}');
  `;
}
