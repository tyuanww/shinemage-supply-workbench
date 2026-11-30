import { readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { listResponseSchema, OrderLineRowSchema } from '@sw/contracts';
import { entityId } from '@sw/domain';
import { factoryReportRepository, importBatchRepository } from '@sw/persistence';
import { expect, it } from 'vitest';
import { SHEETS } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { PO_MASTER_SHEET_NAME, REQUIRED_COLUMNS } from '../../../packages/importers/src/templates/po-master-v1/columns.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { workbookWithBuyer } from './helpers/procurement-buyer-workbook.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';

const ORIGINAL = await readFile(new URL('../../../fixtures/synthetic/po-master-procurement.xlsx', import.meta.url));
const repairedPo = 'PO20261201001097';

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

it('补回正确原件后仍拒绝未校验的旧预览，重新预览只发布原件数量', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const clean = await api.upload('合成正确原件.xlsx', procurementWorkbook(10));
    const altered = await api.upload('合成曾被替换的工作簿.xlsx', procurementWorkbook(91));
    const repo = importBatchRepository(handle.db);
    const legacy = await repo.get(altered.id);
    const fileMeta = typeof legacy.fileMeta === 'object' && legacy.fileMeta !== null
      ? Object.fromEntries(Object.entries(legacy.fileMeta).filter(([key]) => key !== 'verifiedWorkbookSha256')) : {};
    await repo.save({ ...legacy, fileId: entityId(clean.file.sha256), fileMeta });
    const rejected = await api.commit(altered);
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json()).toMatchObject({ error: { details: { reason: 'import_workbook_preview_unverified' } } });
    const lines = async () => listResponseSchema(OrderLineRowSchema).parse(await api.lines(`lane=finished&q=${repairedPo}`)).items;
    expect(await lines()).toEqual([]);
    expect((await api.commit(clean)).statusCode).toBe(200);
    expect(await lines()).toEqual([expect.objectContaining({ qtyOrdered: 10 })]);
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

function procurementWorkbook(quantity: number): Buffer {
  const fields: Partial<Record<(typeof REQUIRED_COLUMNS)[number], string | number>> = {
    OA需求编号: 'OA-合成原件', 供应商: '合成采购供应商', 产品名称: '合成采购品',
    产品条码: '0000000000104', 采购订单号: repairedPo, 订单数量: quantity, OA提报时间: '2026-11-25', 状态: '进行中',
  };
  return Buffer.from(write({ sheets: [{ name: PO_MASTER_SHEET_NAME, rows: [REQUIRED_COLUMNS, REQUIRED_COLUMNS.map(column => fields[column] ?? '')] }] }));
}
