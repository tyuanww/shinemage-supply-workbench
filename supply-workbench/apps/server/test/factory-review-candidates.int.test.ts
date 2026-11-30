import { FactoryReportRowViewSchema, FactoryReviewCandidatesSchema, OrderLineDetailSchema, listResponseSchema, type CreateLineRequest } from '@sw/contracts';
import { expect, it } from 'vitest';
import { SHEETS } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { must, openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';
import { loginAs } from './helpers/server.js';

const po = 'PO20261104005501';
const itemCode = '007';
const barcode = '001122';

it('候选沿用 PO 优先和编码逐级收窄，审核后从采购查到原行', async () => {
  const fixture = await openCandidates();
  try {
    const { app, api, reviewer } = fixture;
    const first = await createOrder(fixture, { nameRaw: '候选甲', poRaw: po, itemCodeRaw: itemCode, barcodeRaw: barcode });
    const second = await createOrder(fixture, { nameRaw: '候选乙', poRaw: po, itemCodeRaw: '００７', barcodeRaw: '００１１２２' });
    await createOrder(fixture, { nameRaw: '不同品号', poRaw: po, itemCodeRaw: '008', barcodeRaw: barcode });
    await createOrder(fixture, { nameRaw: '其他 PO', poRaw: 'PO20261104005502', itemCodeRaw: itemCode, barcodeRaw: barcode });
    const batch = await publish(fixture, 12);
    const [matched, noMatch] = await pending(fixture, batch.id);
    const row = must(matched);
    const response = await app.inject({ url: candidatesPath({ rowId: row.id, batchId: batch.id }), headers: { cookie: reviewer } });
    expect(response.statusCode, response.body).toBe(200);
    const candidates = FactoryReviewCandidatesSchema.parse(response.json());
    expect(candidates).toMatchObject({ basis: 'barcode', page: { total: 2, page: 1 } });
    expect(candidates.items.map(({ orderLineId }) => orderLineId).sort()).toEqual([first, second].sort());
    expect(candidates.items.find(({ orderLineId }) => orderLineId === second)).toEqual({
      orderLineId: second, nameRaw: '候选乙', poRaw: po, itemCodeRaw: '００７', barcodeRaw: '００１１２２',
    });
    const empty = await app.inject({ url: candidatesPath({ rowId: must(noMatch).id, batchId: batch.id }), headers: { cookie: reviewer } });
    expect(empty.statusCode, empty.body).toBe(200);
    expect(empty.json()).toMatchObject({ basis: null, items: [], page: { total: 0 } });

    const link = { url: '/api/v1/factory-reports/in-transit/' + encodeURIComponent(row.id) + '/link',
      headers: { cookie: reviewer } };
    const selected = { orderLineId: second, reviewScope: 'pending' };
    const missingReason = await app.inject({ ...link, method: 'POST', payload: selected });
    expect(missingReason.statusCode, missingReason.body).toBe(400);
    expect((await api.detail(second)).factoryReports.inTransit).toEqual([]);

    const approved = await app.inject({ ...link, method: 'POST', payload: { ...selected, reason: '核对流水后选乙' } });
    expect(approved.statusCode, approved.body).toBe(200);
    expect((await api.detail(second)).factoryReports.inTransit).toMatchObject([{ id: row.id, rowNo: 2, importBatchId: batch.id }]);
    expect((await api.detail(first)).factoryReports.inTransit).toEqual([]);
    const gone = await app.inject({ url: candidatesPath({ rowId: row.id, batchId: batch.id }), headers: { cookie: reviewer } });
    expect(gone.statusCode).toBe(404);
  } finally {
    await fixture.close();
  }
});

it('候选接口按角色和待审批次拒绝越权、错配与已退役的原行', async () => {
  const fixture = await openCandidates();
  try {
    const { app, api, reviewer } = fixture;
    const original = await publish(fixture, 12);
    const row = must((await pending(fixture, original.id))[0]);
    const url = candidatesPath({ rowId: row.id, batchId: original.id });
    expect((await app.inject({ url })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { cookie: api.cookie } })).statusCode).toBe(403);
    const wrongKind = url.replace('/in_transit/', '/stock/');
    expect((await app.inject({ url: wrongKind, headers: { cookie: reviewer } })).statusCode).toBe(404);
    const current = await publish(fixture, 19);
    expect((await app.inject({ url, headers: { cookie: reviewer } })).statusCode).toBe(404);
    const wrongBatch = candidatesPath({ rowId: row.id, batchId: current.id });
    expect((await app.inject({ url: wrongBatch, headers: { cookie: reviewer } })).statusCode).toBe(404);
    const active = must((await pending(fixture, current.id))[0]);
    expect((await app.inject({ url: candidatesPath({ rowId: active.id, batchId: current.id }), headers: { cookie: reviewer } })).statusCode).toBe(200);
  } finally {
    await fixture.close();
  }
});

async function openCandidates() {
  const fixture = await openProcurementImport();
  try {
    const { app, handle } = fixture;
    const api = await procurementImportClient(app, handle);
    const reviewer = await loginAs(app, 'reviewer');
    const admin = await loginAs(app, 'admin');
    const party = await app.inject({ method: 'POST', url: '/api/v1/parties', headers: { cookie: admin },
      payload: { displayName: '合成候选工厂', isSupplier: false, isFactory: true } });
    expect(party.statusCode, party.body).toBe(200);
    return { ...fixture, api, reviewer, factoryId: party.json<{ id: string }>().id };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}

type Fixture = Awaited<ReturnType<typeof openCandidates>>;

async function createOrder({ app, api }: Fixture, payload: Pick<CreateLineRequest, 'poRaw' | 'itemCodeRaw' | 'barcodeRaw' | 'nameRaw'>) {
  const response = await app.inject({ method: 'POST', url: '/api/v1/lines', headers: { cookie: api.cookie },
    payload: { ...payload, lane: 'finished', qtyOrdered: 100, receiverPartyId: '0199f0a0-0000-7000-8000-000000000010' } });
  expect(response.statusCode, response.body).toBe(200);
  return OrderLineDetailSchema.parse(response.json()).line.id;
}

async function publish({ api, factoryId }: Fixture, delivered: number) {
  const sheetRows = [
    [po, '厂报来源原名', '', barcode, '2026-11-04', 100, delivered, 0, 100 - delivered, '否', itemCode],
    ['PO20261104005991', '没有候选的来源', '', '002222', '2026-11-04', 100, delivered, 0, 100 - delivered, '否', '099'],
  ];
  const bytes = write({ sheets: [SHEETS.inTransit, SHEETS.shipment, SHEETS.stock].map((sheet) => ({
    name: sheet.title, rows: [sheet.columns.map(({ name }) => name), ...(sheet === SHEETS.inTransit ? sheetRows : [])],
  })) });
  const batch = await api.uploadFactory({ name: '合成待审候选.xlsx', bytes: Buffer.from(bytes), factoryPartyId: factoryId });
  const committed = await api.commit(batch);
  expect(committed.statusCode, committed.body).toBe(200);
  return batch;
}

async function pending({ app, reviewer }: Fixture, batchId: string) {
  const response = await app.inject({ url: '/api/v1/factory-reports/unlinked?importBatchId=' + batchId, headers: { cookie: reviewer } });
  expect(response.statusCode, response.body).toBe(200);
  return listResponseSchema(FactoryReportRowViewSchema).parse(response.json()).items;
}

function candidatesPath({ rowId, batchId }: { readonly rowId: string; readonly batchId: string }) {
  return '/api/v1/master/factory-review/in_transit/' + encodeURIComponent(rowId) + '/candidates?importBatchId=' + encodeURIComponent(batchId);
}
