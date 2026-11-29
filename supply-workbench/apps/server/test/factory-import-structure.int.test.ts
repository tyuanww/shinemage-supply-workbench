import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { ImportBatchSummarySchema } from '@sw/contracts';
import { entityId, importSourceKey } from '@sw/domain';
import { factoryReportRepository, importBatchRepository, type AppDatabase } from '@sw/persistence';
import { expect, it } from 'vitest';
import { SHEETS } from '../../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';

type Client = Awaited<ReturnType<typeof procurementImportClient>>;
type WorkbookFault = 'missing-stock' | 'invalid-stock-header';
const coverageAttestation = { secret: 'isolated-factory-coverage-test-secret', issuers: ['synthetic-test'] };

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

it('部分厂报覆盖声明不能进入完整快照流程，保留采购部分覆盖', async () => {
  const { app, handle, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const factoryPartyId = 'factory-a';
    const imports = importBatchRepository(handle.db);
    const count = (await imports.list()).length;
    const fileId = await detect(api, factoryWorkbook(10));
    const rejected = await startFile(api, {
      fileId, template: 'factory-progress-v1', factoryPartyId,
      coverageAttestationToken: signCoverage({ fileId, template: 'factory-progress-v1', factoryPartyId }),
    });
    expect({ status: rejected.statusCode, body: rejected.json() }).toMatchObject({
      status: 400, body: { error: { code: 'VALIDATION_FAILED', details: { field: 'coverage' } } },
    });
    expect(await imports.list()).toHaveLength(count);

    const poFile = await detect(api, await readFile(new URL('../../../fixtures/synthetic/po-master-procurement.xlsx', import.meta.url)));
    const accepted = await startFile(api, {
      fileId: poFile, template: 'po-master-v1',
      coverageAttestationToken: signCoverage({ fileId: poFile, template: 'po-master-v1', factoryPartyId: null }),
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const partialPo = ImportBatchSummarySchema.parse(accepted.json());
    expect(partialPo.coverage).toBe('partial');
    expect((await api.commit({ id: partialPo.id, revision: partialPo.revision ?? 0 })).statusCode).toBe(200);
    expect(await imports.get(partialPo.id)).toMatchObject({ coverage: 'partial', status: 'committed' });
  } finally {
    await close();
  }
});

it('旧部分覆盖暂存拒绝提交并保留两家工厂的生效快照', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const imports = importBatchRepository(handle.db);
    const reports = factoryReportRepository(handle.db);
    const current = await uploadFactory({ api, factoryPartyId: 'factory-partial-a', delivered: 11 });
    const other = await uploadFactory({ api, factoryPartyId: 'factory-partial-b', delivered: 15 });
    expect((await api.commit(current)).statusCode).toBe(200);
    expect((await api.commit(other)).statusCode).toBe(200);

    const staged = await uploadFactory({ api, factoryPartyId: 'factory-partial-a', delivered: 21 });
    await imports.save({ ...await imports.get(staged.id), coverage: 'partial' });
    const rejected = await api.commit(staged);
    expect({ status: rejected.statusCode, body: rejected.json() }).toMatchObject({
      status: 409, body: { error: { code: 'STATE_CONFLICT', details: { state: 'factory_partial_publication_unsupported' } } },
    });
    expect(await imports.get(staged.id)).toMatchObject({ status: 'parsed', committedAt: null, coverage: 'partial' });
    const [newRow] = await imports.listRows(staged.id);
    expect(await reports.find(`${newRow?.id}:report`)).toBeUndefined();
    for (const [active, quantity] of [[current, 11], [other, 15]] as const) {
      expect(await imports.get(active.id)).toMatchObject({ status: 'committed', supersededAt: null });
      const [row] = await imports.listRows(active.id);
      expect(await reports.find(`${row?.id}:report`)).toMatchObject({
        importBatchId: active.id, raw: { qtyDeliveredFactory: { value: quantity } },
      });
    }
  } finally {
    await close();
  }
});

function signCoverage({ fileId, template, factoryPartyId }: { readonly fileId: string; readonly template: string; readonly factoryPartyId: string | null }): string {
  const value = Buffer.from(JSON.stringify({
    attestationId: randomUUID(), template, factoryPartyId, sourceKey: importSourceKey({ template, factoryPartyId }),
    coverage: 'partial', payloadSha256: fileId, issuer: coverageAttestation.issuers[0],
    issuedAt: new Date(Date.now() - 60_000).toISOString(), expiresAt: new Date(Date.now() + 60_000).toISOString(),
  })).toString('base64url');
  return value + '.' + createHmac('sha256', coverageAttestation.secret).update(value).digest('base64url');
}

async function simulateLegacyPreview({ db, id, missingFile }: { readonly db: AppDatabase; readonly id: string; readonly missingFile?: boolean }) {
  const imports = importBatchRepository(db);
  const batch = await imports.get(id);
  const fileMeta = typeof batch.fileMeta === 'object' && batch.fileMeta !== null
    ? Object.fromEntries(Object.entries(batch.fileMeta).filter(([key]) => key !== 'factoryRequiredSheetsValidated'))
    : {};
  await imports.save({ ...batch, status: 'parsed', error: null, fileMeta, ...(missingFile === true ? { fileId: entityId('0'.repeat(64)) } : {}) });
}

async function uploadFactory({ api, factoryPartyId, delivered, fault }: { readonly api: Client; readonly factoryPartyId: string; readonly delivered: number; readonly fault?: WorkbookFault }) {
  const fileId = await detect(api, factoryWorkbook(delivered, fault));
  const started = await startFile(api, { fileId, template: 'factory-progress-v1', factoryPartyId });
  expect(started.statusCode, started.body).toBe(200);
  const batch = ImportBatchSummarySchema.parse(started.json());
  return { ...batch, revision: batch.revision ?? 0 };
}

async function detect(api: Client, bytes: Uint8Array): Promise<string> {
  const boundary = '----sw-factory-structure';
  const detected = await api.app.inject({
    method: 'POST', url: '/api/v1/imports/detect',
    headers: { cookie: api.cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="factory.xlsx"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  });
  expect(detected.statusCode, detected.body).toBe(200);
  return detected.json<{ readonly fileId: string }>().fileId;
}

function startFile(api: Client, { coverageAttestationToken, ...payload }: {
  readonly fileId: string; readonly template: string; readonly factoryPartyId?: string; readonly coverageAttestationToken?: string;
}) {
  return api.app.inject({
    method: 'POST', url: '/api/v1/imports', payload,
    headers: { cookie: api.cookie, ...(coverageAttestationToken === undefined ? {} : { 'x-import-coverage-attestation': coverageAttestationToken }) },
  });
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
