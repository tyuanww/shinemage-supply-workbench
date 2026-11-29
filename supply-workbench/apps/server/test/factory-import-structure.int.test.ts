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

it('同厂发布后拒绝过期预览，原样重传及其他工厂的预览仍可提交', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const imports = importBatchRepository(handle.db);
    const reports = factoryReportRepository(handle.db);
    const factoryPartyId = 'factory-stale-preview';
    const current = await uploadFactory({ api, factoryPartyId, delivered: 10 });
    expect((await api.commit(current)).statusCode).toBe(200);
    const old = await uploadFactory({ api, factoryPartyId, delivered: 20 });
    const updatedFile = await detect(api, factoryWorkbook(30));
    const first = await startFactory({ api, factoryPartyId, fileId: updatedFile });
    const duplicate = await startFactory({ api, factoryPartyId, fileId: updatedFile });
    const other = await uploadFactory({ api, factoryPartyId: 'factory-stale-other', delivered: 40 });

    expect((await api.commit(first)).statusCode).toBe(200);
    expect((await api.commit(other)).statusCode).toBe(200);
    const replay = await api.commit(duplicate);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(ImportBatchSummarySchema.parse(replay.json())).toMatchObject({ status: 'discarded', error: expect.stringContaining(first.id) });

    const rejected = await api.commit(old);
    expect({ status: rejected.statusCode, body: rejected.json() }).toMatchObject({
      status: 409, body: { error: { code: 'STATE_CONFLICT', details: { state: 'factory_snapshot_preview_changed' } } },
    });
    expect(await imports.get(old.id)).toMatchObject({ status: 'parsed', committedAt: null });
    const [oldRow] = await imports.listRows(old.id);
    expect(oldRow?.rowNo).toBe(2);
    expect(await reports.find(`${oldRow?.id}:report`)).toBeUndefined();
    expect(await imports.get(first.id)).toMatchObject({ status: 'committed', supersededAt: null });
    const [activeRow] = await imports.listRows(first.id);
    expect(await reports.find(`${activeRow?.id}:report`)).toMatchObject({ raw: { qtyDeliveredFactory: { value: 30 } } });

    const refreshed = await startFactory({ api, factoryPartyId, fileId: (await imports.get(old.id)).fileId });
    expect((await api.commit(refreshed)).statusCode).toBe(200);
    expect(await imports.get(first.id)).toMatchObject({ status: 'committed', supersededAt: expect.any(String) });
    expect(await imports.get(other.id)).toMatchObject({ status: 'committed', supersededAt: null });
    const [newRow] = await imports.listRows(refreshed.id);
    expect(await reports.find(`${newRow?.id}:report`)).toMatchObject({ raw: { qtyDeliveredFactory: { value: 20 } }, rowNo: 2 });
  } finally {
    await close();
  }
});

it('未记录生效版本的旧厂报预览必须重新上传，原回执可回读', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const imports = importBatchRepository(handle.db);
    const factoryPartyId = 'factory-old-preview';
    const current = await uploadFactory({ api, factoryPartyId, delivered: 10 });
    expect((await api.commit(current)).statusCode).toBe(200);
    const draft = await uploadFactory({ api, factoryPartyId, delivered: 20 });
    const batch = await imports.get(draft.id);
    const { fileMeta } = batch;
    if (typeof fileMeta !== 'object' || fileMeta === null) throw new Error('缺少上传文件元数据');
    await imports.save({ ...batch, fileMeta: Object.fromEntries(Object.entries(fileMeta).filter(([key]) => key !== 'factorySnapshotBaseline')) });

    const rejected = await api.commit(draft);
    expect({ status: rejected.statusCode, body: rejected.json() }).toMatchObject({
      status: 409, body: { error: { code: 'STATE_CONFLICT', details: { state: 'factory_snapshot_preview_required' } } },
    });
    const readback = await app.inject({ url: `/api/v1/imports/${current.id}`, headers: { cookie: api.cookie } });
    expect(readback.statusCode, readback.body).toBe(200);
    expect(ImportBatchSummarySchema.parse(readback.json())).toMatchObject({ status: 'committed', id: current.id });
    expect(await imports.get(current.id)).toMatchObject({ supersededAt: null });
  } finally {
    await close();
  }
});

it.skipIf(process.env.CG03_TEST_DATABASE_URL === undefined)('两份同厂预览并发提交只生效一份', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const imports = importBatchRepository(handle.db);
    const reports = factoryReportRepository(handle.db);
    const factoryPartyId = 'factory-concurrent-preview';
    const first = await uploadFactory({ api, factoryPartyId, delivered: 10 });
    const second = await uploadFactory({ api, factoryPartyId, delivered: 20 });
    const session = await handle.session();
    const commands = [first, second];
    let pending: Promise<Awaited<ReturnType<Client['commit']>>[]> | undefined;
    try {
      await session.exec('begin');
      await session.exec("select pg_advisory_xact_lock(hashtextextended('supply.follow-up.factory-snapshot:factory-concurrent-preview', 0))");
      pending = Promise.all(commands.map((batch) => api.commit(batch)));
      void pending.catch(() => undefined);
      await expect.poll(() => handle.exec(`
        select exists (select 1 from pg_stat_activity where datname = current_database()
          and wait_event = 'advisory' and query like '%supply.follow-up.factory-snapshot:%') as waiting
      `)).toMatchObject({ rows: [{ waiting: true }] });
    } finally {
      await session.exec('rollback');
      session.release();
      await pending;
    }
    if (pending === undefined) throw new Error('未发起并发提交');
    const responses = await pending;
    const outcomes = responses.map(({ statusCode }) => statusCode);
    expect([...outcomes].sort()).toEqual([200, 409]);
    const winner = commands.find((_, index) => outcomes[index] === 200);
    const loser = commands.find((_, index) => outcomes[index] === 409);
    if (winner === undefined || loser === undefined) throw new Error('缺少提交结果');
    expect(responses.find(({ statusCode }) => statusCode === 409)?.json()).toMatchObject({
      error: { code: 'STATE_CONFLICT', details: { state: 'factory_snapshot_preview_changed' } },
    });
    expect(await imports.get(winner.id)).toMatchObject({ status: 'committed', supersededAt: null });
    expect(await imports.get(loser.id)).toMatchObject({ status: 'parsed', committedAt: null });
    const [winnerRow] = await imports.listRows(winner.id);
    const [loserRow] = await imports.listRows(loser.id);
    expect(await reports.find(`${winnerRow?.id}:report`)).toMatchObject({ importBatchId: winner.id, rowNo: 2 });
    expect(await reports.find(`${loserRow?.id}:report`)).toBeUndefined();
    expect(await handle.exec(`
      select count(*)::int as commits from audit_log join import_batches on audit_log.entity_id = import_batches.id
      where action = 'import.commit' and factory_party_id = 'factory-concurrent-preview'
    `)).toMatchObject({ rows: [{ commits: 1 }] });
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
  return startFactory({ api, factoryPartyId, fileId });
}

async function startFactory({ api, factoryPartyId, fileId }: { readonly api: Client; readonly factoryPartyId: string; readonly fileId: string }) {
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
