import { readFile } from 'node:fs/promises';
import {
  BatchViewSchema,
  FactoryReportRowViewSchema,
  ImportBatchSummarySchema,
  OrderLineDetailSchema,
  OrderLineRowSchema,
  PartyViewSchema,
  ReceiptViewSchema,
  ShipmentViewSchema,
  listResponseSchema,
} from '@sw/contracts';
import { spreadsheetWriter } from '@sw/report-renderers';
import { expect, it } from 'vitest';
import { SHEETS, type SheetSpec } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { must, openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';
import { loginAs } from './helpers/server.js';

const PO = 'PO20261117009001';
const BARCODE = '9900000000001';
const NAME = '测试成品水';
const ITEM_CODE = '70000001';
const FACTORY = '试点合成工厂';
const WAREHOUSE = '0199f0a0-0000-7000-8000-000000000010';
const PO_FILE = '试点采购总表.xlsx';
const FACTORY_FILE = '试点工厂周表.xlsx';
const MASTER_SHEET = '采购订单总表';
const SHIPPED_DAY = '2026-11-23';
const RECEIVED_DAY = '2026-11-24';
const CONFIRMED_DAY = '2026-11-27';
const FACTORY_TABLES = { in_transit: 'in-transit', shipment: 'shipment', stock: 'stock' };

it('同一订单发布采购总表和工厂周表，可回查两份来源且重传保持独立履约事实', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const reviewer = await loginAs(app, 'reviewer');
    const factoryPartyId = await createFactory(api, FACTORY);
    const queue = { cookie: reviewer, factoryPartyId };

    const purchaseBytes = await readFile(new URL('../../../fixtures/synthetic/po-master-procurement.xlsx', import.meta.url));
    const purchase = await api.upload(PO_FILE, purchaseBytes);
    expect(purchase).toMatchObject({ status: 'parsed', template: 'po-master-v1', file: { originalName: PO_FILE } });
    const before = await api.preview(purchase);
    expect(before.submission).toBeUndefined();
    expect(before.finishedRows.find(({ poRaw }) => poRaw === PO)).toMatchObject({
      source: { sheetName: MASTER_SHEET, rowNo: 2 }, productCodeRaw: BARCODE, quantity: 100000,
    });
    expect(await queryOrder(api)).toEqual([]);
    expect(await readOk(api.commit(purchase), ImportBatchSummarySchema)).toMatchObject({ status: 'committed' });
    const finished = await api.preview(purchase);
    const lineId = must(finished.submission?.finished.find(({ sheetName, rowNo }) => sheetName === MASTER_SHEET && rowNo === 2)?.orderLineId);
    expect(await queryOrder(api)).toMatchObject([{ id: lineId, qtyOrdered: 100000, barcodeRaw: BARCODE }]);
    const delivery = await recordDelivery(api, lineId);

    const factoryBytes = factoryWorkbook(FACTORY);
    const report = await api.uploadFactory({ name: FACTORY_FILE, bytes: factoryBytes, factoryPartyId });
    expect(report).toMatchObject({ status: 'parsed', factoryParty: { id: factoryPartyId }, stats: { byAction: { create: 3 } } });
    expect(await factoryQueue(api, queue)).toEqual([]);
    expect(await readOk(api.commit(report), ImportBatchSummarySchema)).toMatchObject({
      status: 'committed', source: { supersededAt: null }, factoryReceipt: { publishedRows: 3, pendingRows: 3 },
    });
    const observations = await factoryQueue(api, queue);
    expect(observations).toHaveLength(3);
    expect((await api.detail(lineId)).line.factoryDeliveredQty.value).toBeNull();
    for (const row of observations) {
      if (row.kind !== 'in_transit' && row.kind !== 'shipment' && row.kind !== 'stock') throw new Error('试点周表出现非预期的上报类型');
      expect(row).toMatchObject({ importBatchId: report.id, rowNo: 2, linkedOrderLineId: null, linkStatus: 'unlinked', payload: { po: { value: { poNorm: PO } } } });
      const url = `/api/v1/factory-reports/${FACTORY_TABLES[row.kind]}/${encodeURIComponent(row.id)}/link`;
      const link = (cookie: string) => app.inject({ method: 'POST', url, headers: { cookie }, payload: { orderLineId: lineId } });
      expect((await link(api.cookie)).statusCode).toBe(403);
      expect(await readOk(link(reviewer), FactoryReportRowViewSchema)).toMatchObject({ linkedOrderLineId: lineId, linkStatus: 'manual' });
    }

    const published = await api.detail(lineId);
    expect(published.po.poRaw).toBe(PO);
    expect(published.sourceFiles).toMatchObject({ [purchase.id]: PO_FILE, [report.id]: FACTORY_FILE });
    expect(published.snapshot?.fields.statusReported).toMatchObject({
      value: '进行中', provenance: { kind: 'import', template: 'po-master-v1', importBatchId: purchase.id, sheet: MASTER_SHEET, rowNo: 2 },
    });
    expect(published.factoryReports.inTransit).toMatchObject([{
      importBatchId: report.id, sheetName: SHEETS.inTransit.title, rowNo: 2,
      payload: { qtyRequired: { value: 98000 }, qtyDeliveredFactory: { value: 400 } },
    }]);
    expect(published.factoryReports.shipments).toMatchObject([{
      importBatchId: report.id, sheetName: SHEETS.shipment.title, rowNo: 2,
      originalCells: { qty: '0400' },
      payload: { qty: { value: 400 }, shipOrArriveOn: { value: SHIPPED_DAY } },
    }]);
    expect(published.factoryReports.stock).toMatchObject([{
      importBatchId: report.id, sheetName: SHEETS.stock.title, rowNo: 2, payload: { qtyOnHand: { value: 170 } },
    }]);
    expect(published.batches).toEqual([delivery]);
    expect(await queryOrder(api)).toMatchObject([{
      id: lineId, qtyOrdered: 100000, receivedQty: 80,
      factoryDeliveredQty: { value: 400, provenance: { importBatchId: report.id, sheet: SHEETS.shipment.title, rowNo: 2 } },
    }]);

    const purchaseReplay = await api.upload('试点采购总表重传.xlsx', purchaseBytes);
    const reportReplay = await api.uploadFactory({ name: '试点工厂周表重传.xlsx', bytes: factoryBytes, factoryPartyId });
    expect(purchaseReplay.file.sha256).toBe(purchase.file.sha256);
    expect(reportReplay.file.sha256).toBe(report.file.sha256);
    expect(await readOk(api.commit(purchaseReplay), ImportBatchSummarySchema)).toMatchObject({ status: 'discarded', procurementReplayOf: purchase.id });
    const reportResult = await readOk(api.commit(reportReplay), ImportBatchSummarySchema);
    expect(reportResult.status).toBe('discarded');
    expect(reportResult.error).toContain(report.id);
    const active = await readOk(app.inject({ url: `/api/v1/imports/${report.id}`, headers: { cookie: api.cookie } }), ImportBatchSummarySchema);
    expect(active).toMatchObject({
      status: 'committed', source: { supersededAt: null }, factoryReceipt: { publishedRows: 3, pendingRows: 0 },
    });
    const after = await api.detail(lineId);
    expect(after.batches).toEqual([delivery]);
    expect(after.factoryReports).toEqual(published.factoryReports);
    expect(after.snapshot).toEqual(published.snapshot);
    expect(after.sourceFiles).toEqual(published.sourceFiles);
    expect(await factoryQueue(api, queue)).toEqual([]);
    expect(await queryOrder(api)).toMatchObject([{ id: lineId, qtyOrdered: 100000, receivedQty: 80, factoryDeliveredQty: { value: 400 } }]);
  } finally {
    await close();
  }
}, 90_000);

type Api = Awaited<ReturnType<typeof procurementImportClient>>;

async function readOk<T>(request: ReturnType<Api['commit']>, schema: { parse(input: unknown): T }): Promise<T> {
  const response = await request;
  expect(response.statusCode, response.body).toBe(200);
  return schema.parse(response.json());
}

async function queryOrder(api: Api) {
  return listResponseSchema(OrderLineRowSchema).parse(await api.lines(`lane=finished&q=${PO}`)).items;
}

async function createFactory(api: Api, displayName: string): Promise<string> {
  const factory = await readOk(api.app.inject({
    method: 'POST', url: '/api/v1/parties', headers: { cookie: await loginAs(api.app, 'admin') },
    payload: { displayName, isSupplier: false, isFactory: true },
  }), PartyViewSchema);
  return factory.id;
}

async function factoryQueue(api: Api, { cookie, factoryPartyId }: { readonly cookie: string; readonly factoryPartyId: string }) {
  const queue = await readOk(api.app.inject({
    url: '/api/v1/factory-reports/unlinked',
    headers: { cookie },
  }), listResponseSchema(FactoryReportRowViewSchema));
  return queue.items.filter((row) => row.factoryPartyId === factoryPartyId);
}

async function recordDelivery(api: Api, lineId: string) {
  const headers = { cookie: api.cookie };
  const line = `/api/v1/lines/${encodeURIComponent(lineId)}`;
  await readOk(api.app.inject({ method: 'PATCH', url: line, headers, payload: { unit: '件' } }), OrderLineDetailSchema);
  const demand = await readOk(api.app.inject({
    method: 'POST', url: `${line}/batches`, headers, payload: { plannedQty: 500, receiverPartyId: WAREHOUSE },
  }), BatchViewSchema);
  const batch = `/api/v1/batches/${demand.id}`;
  const confirmed = await readOk(api.app.inject({
    method: 'PATCH', url: batch, headers, payload: { dateBuyerConfirmed: CONFIRMED_DAY },
  }), BatchViewSchema);
  const shipment = await readOk(api.app.inject({
    method: 'POST', url: `${batch}/shipments`, headers,
    payload: { qty: 120, shippedOn: SHIPPED_DAY, fulfillment: { kind: 'verified', unit: '件', evidence: '合成交运单' } },
  }), ShipmentViewSchema);
  const receipt = await readOk(api.app.inject({
    method: 'POST', url: `${batch}/receipts`, headers,
    payload: {
      qty: 80, receivedOn: RECEIVED_DAY, category: 'finished',
      fulfillment: { kind: 'received', unit: '件', evidence: '合成签收单', disposition: 'normal' },
    },
  }), ReceiptViewSchema);
  const saved = must((await api.detail(lineId)).batches[0]);
  expect(saved).toMatchObject({
    id: demand.id, dateBuyerConfirmed: CONFIRMED_DAY, firstConfirmedDate: CONFIRMED_DAY, plannedQty: 500,
    dateChanges: [{ oldValue: null, newValue: CONFIRMED_DAY }],
    shippedQty: 120, receivedQty: 80, shipments: [shipment], receipts: [receipt],
    fulfillment: { unit: '件', unshippedQty: 380, inTransitQty: 40, receivedQty: 80 },
  });
  expect(saved.dateChanges).toEqual(confirmed.dateChanges);
  return saved;
}

function factoryWorkbook(factoryName: string): Buffer {
  const sheet = (spec: SheetSpec, row: readonly (string | number | null)[]) => ({
    name: spec.title,
    rows: [spec.columns.map(({ name }) => name), row],
  });
  const sheets = [
    sheet(SHEETS.inTransit, [PO, NAME, factoryName, BARCODE, '2026-11-17', 98000, 400, 170, 97430, '否', ITEM_CODE]),
    sheet(SHEETS.shipment, [PO, ITEM_CODE, NAME, 'SYNTHETIC-01', '0400', null, null, null, SHIPPED_DAY]),
    sheet(SHEETS.stock, [PO, ITEM_CODE, NAME, 'SYNTHETIC-01', 170, null, null, '2026-11-22', '是']),
  ];
  return Buffer.from(spreadsheetWriter().write({ sheets }));
}
