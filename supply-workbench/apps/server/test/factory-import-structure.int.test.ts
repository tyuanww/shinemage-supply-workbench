import { ImportBatchSummarySchema } from '@sw/contracts';
import { entityId } from '@sw/domain';
import { factoryReportRepository, importBatchRepository, type AppDatabase } from '@sw/persistence';
import { expect, it } from 'vitest';
import { SHEETS } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';

type Client = Awaited<ReturnType<typeof procurementImportClient>>;
type WorkbookFault = 'missing-stock' | 'invalid-stock-header';

it('旧厂报暂存使用原表复验；只替换相同工厂的有效快照', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const imports = importBatchRepository(handle.db);
    const reports = factoryReportRepository(handle.db);
    const activeA = await uploadFactory({ api, factoryPartyId: 'factory-a', delivered: 10 });
    const activeB = await uploadFactory({ api, factoryPartyId: 'factory-b', delivered: 10 });
    expect((await api.commit(activeA)).statusCode).toBe(200);
    expect((await api.commit(activeB)).statusCode).toBe(200);
    expect((await imports.get(activeB.id)).status).toBe('committed');

    for (const scenario of ['missing-stock', 'invalid-stock-header', 'missing-file'] as const) {
      const candidate = await uploadFactory({ api, factoryPartyId: 'factory-a', delivered: 20, ...(scenario === 'missing-file' ? {} : { fault: scenario }) });
      await simulateLegacyPreview({ db: handle.db, id: candidate.id, missingFile: scenario === 'missing-file' });
      const response = await api.commit(candidate);
      expect({ status: response.statusCode, body: response.json() }).toMatchObject({
        status: 400, body: { error: { code: 'VALIDATION_FAILED', message: expect.stringContaining('重新上传') } },
      });
      expect(await imports.get(candidate.id)).toMatchObject({ status: 'parsed', committedAt: null });
      expect(await imports.get(activeA.id)).toMatchObject({ status: 'committed', supersededAt: null });
      const [row] = await imports.listRows(candidate.id);
      expect(row?.rowNo).toBe(2);
      expect(await reports.find(`${row?.id}:report`)).toBeUndefined();
    }

    const validLegacy = await uploadFactory({ api, factoryPartyId: 'factory-a', delivered: 30 });
    await simulateLegacyPreview({ db: handle.db, id: validLegacy.id });
    expect((await api.commit(validLegacy)).statusCode).toBe(200);
    expect(await imports.get(activeA.id)).toMatchObject({ status: 'committed', supersededAt: expect.any(String) });
    expect(await imports.get(validLegacy.id)).toMatchObject({ status: 'committed', supersededAt: null, coverage: 'full_snapshot' });
    expect(await imports.get(activeB.id)).toMatchObject({ status: 'committed', supersededAt: null, coverage: 'full_snapshot' });
    for (const [batchId, factoryPartyId, delivered] of [[activeA.id, 'factory-a', 10], [validLegacy.id, 'factory-a', 30], [activeB.id, 'factory-b', 10]] as const) {
      const [row] = await imports.listRows(batchId);
      expect(row?.rowNo).toBe(2);
      expect(await reports.find(`${row?.id}:report`)).toMatchObject({
        importBatchId: batchId, factoryPartyId, rowNo: 2, sheetName: SHEETS.inTransit.title,
        raw: { qtyDeliveredFactory: { value: delivered } },
      });
    }
  } finally {
    await close();
  }
});

async function simulateLegacyPreview({ db, id, missingFile }: { readonly db: AppDatabase; readonly id: string; readonly missingFile?: boolean }) {
  const imports = importBatchRepository(db);
  const batch = await imports.get(id);
  const fileMeta = typeof batch.fileMeta === 'object' && batch.fileMeta !== null
    ? Object.fromEntries(Object.entries(batch.fileMeta).filter(([key]) => key !== 'factoryRequiredSheetsValidated'))
    : {};
  await imports.save({ ...batch, status: 'parsed', error: null, fileMeta, ...(missingFile === true ? { fileId: entityId('0'.repeat(64)) } : {}) });
}

async function uploadFactory({ api, factoryPartyId, delivered, fault }: { readonly api: Client; readonly factoryPartyId: string; readonly delivered: number; readonly fault?: WorkbookFault }) {
  const boundary = '----sw-factory-structure';
  const detected = await api.app.inject({
    method: 'POST', url: '/api/v1/imports/detect',
    headers: { cookie: api.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="factory.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
      factoryWorkbook(delivered, fault), Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(detected.statusCode, detected.body).toBe(200);
  const started = await api.app.inject({ method: 'POST', url: '/api/v1/imports', headers: { cookie: api.cookie }, payload: { fileId: detected.json<{ readonly fileId: string }>().fileId, template: 'factory-progress-v1', factoryPartyId } });
  expect(started.statusCode, started.body).toBe(200);
  const batch = ImportBatchSummarySchema.parse(started.json());
  return { ...batch, revision: batch.revision ?? 0 };
}

function factoryWorkbook(delivered: number, fault?: WorkbookFault): Uint8Array {
  const sheets = [SHEETS.inTransit, SHEETS.shipment];
  if (fault !== 'missing-stock') sheets.push(SHEETS.stock);
  return write({ sheets: sheets.map((sheet) => ({
    name: sheet.title,
    rows: [
      sheet === SHEETS.stock && fault === 'invalid-stock-header' ? ['订单号'] : sheet.columns.map((column) => column.name),
      ...(sheet === SHEETS.inTransit ? [['PO20260920000001', '合成商品', '', '6975853662700', '2026-09-20', 100, delivered, 0, 100 - delivered, '否', '70007018']] : []),
    ],
  })) });
}
