import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { factoryReportRepository, importBatchRepository } from '@sw/persistence';
import { expect, it } from 'vitest';
import { SHEETS } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { workbookWithBuyer } from './helpers/procurement-buyer-workbook.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';

const ORIGINAL = await readFile(new URL('../../../fixtures/synthetic/po-master-procurement.xlsx', import.meta.url));

it('采购原件丢失或换成另一有效工作簿时无法发布，补传原件后沿用预览', async () => {
  const { app, handle, uploadDir, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const draft = await api.upload('合成采购原件.xlsx', ORIGINAL);
    const { sha256 } = draft.file;
    const originalPath = join(uploadDir, sha256.slice(0, 2), sha256);
    const ordersBefore = await api.lines('lane=finished');
    await unlink(originalPath);
    const missing = await api.commit(draft);
    expect({ status: missing.statusCode, body: missing.json() }).toMatchObject({
      status: 400, body: { error: { code: 'VALIDATION_FAILED', details: { reason: 'import_workbook_unverified' } } },
    });
    const changed = workbookWithBuyer(ORIGINAL, 'literal');
    expect(changed).not.toEqual(ORIGINAL);
    await writeFile(originalPath, changed);
    const incorrectPreview = await app.inject({ method: 'POST', url: '/api/v1/imports', headers: { cookie: api.cookie },
      payload: { fileId: sha256, template: 'po-master-v1' } });
    expect(incorrectPreview.statusCode).toBe(404);
    expect((await api.commit(draft)).statusCode).toBe(400);
    expect(await api.lines('lane=finished')).toEqual(ordersBefore);
    expect(await importBatchRepository(handle.db).get(draft.id)).toMatchObject({ status: 'parsed', committedAt: null });

    const renewed = await api.upload('合成采购原件补传.xlsx', ORIGINAL);
    expect(renewed.file.sha256).toBe(sha256);
    expect(await readFile(originalPath)).toEqual(ORIGINAL);
    const committed = await api.commit(draft);
    expect(committed.statusCode, committed.body).toBe(200);
    expect((await api.commit(renewed)).json()).toMatchObject({ status: 'discarded', procurementReplayOf: draft.id });
    expect((await api.commit(draft)).json()).toEqual(committed.json());
  } finally {
    await close();
  }
});

it('工厂周报已验证必需页仍须保有原件，缺件时上一份快照继续生效', async () => {
  const { app, handle, uploadDir, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const factoryPartyId = 'factory-workbook-integrity';
    const prior = await api.uploadFactory({ name: '上周合成周报.xlsx', bytes: factoryWorkbook(10), factoryPartyId });
    expect((await api.commit(prior)).statusCode).toBe(200);
    const bytes = factoryWorkbook(20);
    const draft = await api.uploadFactory({ name: '本周合成周报.xlsx', bytes, factoryPartyId });
    const { sha256 } = draft.file;
    await unlink(join(uploadDir, sha256.slice(0, 2), sha256));
    const rejected = await api.commit(draft);
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json()).toMatchObject({ error: { details: { reason: 'import_workbook_unverified' } } });
    const repo = importBatchRepository(handle.db);
    const [row] = await repo.listRows(draft.id);
    expect(await factoryReportRepository(handle.db).find(`${row?.id}:report`)).toBeUndefined();
    expect(await repo.get(prior.id)).toMatchObject({ supersededAt: null, status: 'committed' });
    expect(await repo.get(draft.id)).toMatchObject({ status: 'parsed', committedAt: null });
    await api.uploadFactory({ name: '补传合成周报.xlsx', bytes, factoryPartyId });
    expect((await api.commit(draft)).statusCode).toBe(200);
    expect(await repo.get(prior.id)).toMatchObject({ supersededAt: expect.any(String) });
    expect(await repo.get(draft.id)).toMatchObject({ status: 'committed' });
  } finally {
    await close();
  }
});

function factoryWorkbook(delivered: number): Buffer {
  return Buffer.from(write({ sheets: [SHEETS.inTransit, SHEETS.shipment, SHEETS.stock].map(sheet => ({
    name: sheet.title,
    rows: [sheet.columns.map(column => column.name),
      ...(sheet === SHEETS.inTransit ? [['PO20260920000001', '合成商品', '', '6975853662700', '2026-09-20', 100, delivered, 0, 100 - delivered, '否', '70007018']] : [])],
  })) }));
}
