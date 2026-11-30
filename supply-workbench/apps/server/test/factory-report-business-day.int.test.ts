import { FreshnessResponseSchema, ImportBatchSummarySchema } from '@sw/contracts';
import { factoryReportRepository, importBatchRepository } from '@sw/persistence';
import { expect, it } from 'vitest';
import { coverageAttestation, detect, factoryWorkbook, signCoverage, startFile, type FactoryImportClient as Client } from './helpers/factory-import.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';
import { loginAs } from './helpers/server.js';

it('已签厂报可补传历史，当前读面不变，同一原件按来源和业务日重传', async () => {
  const { app, handle, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const reviewer = await loginAs(app, 'reviewer');
    const factoryPartyId = 'factory-business-day';
    const current = await stageFactory({ api, factoryPartyId, delivered: 30, day: '2026-11-19' });
    const currentSaved = await requireCommitted(api, current);
    const old = await stageFactory({ api, factoryPartyId, delivered: 10, day: '2026-11-12' });
    expect(old.source).toMatchObject({ reportDay: '2026-11-12', isArchivePreview: true });
    const archived = await requireCommitted(api, old);
    expect(archived.source).toMatchObject({ reportDay: '2026-11-12', historyOnly: true, supersededAt: expect.any(String) });
    const rows = await app.inject({ url: `/api/v1/imports/${old.id}/rows`, headers: { cookie: api.cookie } });
    expect(rows.statusCode, rows.body).toBe(200);
    expect(rows.json()).toMatchObject({ items: [{ sheetName: '在途订单汇总', rowNo: 2 }] });
    const imports = importBatchRepository(handle.db);
    const reports = factoryReportRepository(handle.db);
    const [archivedRow] = await imports.listRows(old.id);
    expect(archivedRow).toMatchObject({ parsed: { qtyDeliveredFactory: { value: 10 } } });
    expect(await reports.find(`${archivedRow?.id}:report`)).toBeUndefined();
    expect(await imports.get(current.id)).toMatchObject({ supersededAt: null });
    expect(await pendingSize(api, { cookie: reviewer, batchId: current.id })).toBe(1);
    expect(await pendingSize(api, { cookie: reviewer, batchId: old.id })).toBe(0);
    const freshness = await app.inject({ url: '/api/v1/meta/freshness', headers: { cookie: api.cookie } });
    expect(FreshnessResponseSchema.parse(freshness.json()).sources).toContainEqual(expect.objectContaining({
      factoryPartyId, lastCommittedAt: currentSaved.committedAt,
    }));

    const duplicate = await stageFactory({ api, factoryPartyId, delivered: 10, day: '2026-11-12' });
    const replay = await api.commit(duplicate);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toMatchObject({ status: 'discarded', source: { replayOf: old.id } });
    const next = await stageFactory({ api, factoryPartyId, delivered: 30, day: '2026-11-26' });
    expect((await requireCommitted(api, next)).source).toMatchObject({ reportDay: '2026-11-26', supersededAt: null });
    expect((await imports.get(current.id)).supersededAt).not.toBeNull();
    expect(await pendingSize(api, { cookie: reviewer, batchId: old.id })).toBe(0);
  } finally {
    await close();
  }
});

it('日期序列要求继续签署业务日，未签的同日修订和无日期旧基线保持原样', async () => {
  const { app, handle, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const factoryPartyId = 'factory-signed-current';
    const current = await stageFactory({ api, factoryPartyId, delivered: 30, day: '2026-11-19' });
    await requireCommitted(api, current);
    const unsigned = await stageFactory({ api, factoryPartyId, delivered: 50 });
    await expectFactoryConflict(api, { batch: unsigned, state: 'factory_report_day_required' });
    const sameDay = await stageFactory({ api, factoryPartyId, delivered: 55, day: '2026-11-19' });
    await expectFactoryConflict(api, { batch: sameDay, state: 'factory_report_period_revision_required' });
    const legacyParty = 'factory-legacy-baseline';
    const legacy = await stageFactory({ api, factoryPartyId: legacyParty, delivered: 60 });
    await requireCommitted(api, legacy);
    const signed = await stageFactory({ api, factoryPartyId: legacyParty, delivered: 70, day: '2026-11-26' });
    await expectFactoryConflict(api, { batch: signed, state: 'factory_report_day_baseline_required' });
    const imports = importBatchRepository(handle.db);
    for (const batch of [legacy, current]) expect(await imports.get(batch.id)).toMatchObject({ status: 'committed', supersededAt: null });
    for (const batch of [unsigned, sameDay, signed]) expect(await imports.get(batch.id)).toMatchObject({ status: 'parsed' });
  } finally {
    await close();
  }
});

it('只接收与原件和工厂一致的有效业务日声明', async () => {
  const { app, handle, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const template = 'factory-progress-v1';
    const factoryPartyId = 'factory-date-proof';
    const fileId = await detect(api, factoryWorkbook(80));
    const claims = { fileId, template, factoryPartyId, day: '2026-11-26' };
    const invalidClaims = [
      { ...claims, day: '2026-11-31' },
      { ...claims, fileId: '0'.repeat(64) },
      { ...claims, factoryPartyId: 'other-factory' },
    ];
    for (const claim of invalidClaims) {
      const response = await startFile(api, { fileId, template, factoryPartyId, coverageAttestationToken: signCoverage(claim) });
      expect(response.statusCode, response.body).toBe(400);
    }
    expect((await importBatchRepository(handle.db).list()).filter((batch) => batch.factoryPartyId === factoryPartyId)).toHaveLength(0);
  } finally {
    await close();
  }
});

async function pendingSize(api: Client, { cookie, batchId }: { readonly cookie: string; readonly batchId: string }): Promise<number> {
  const result = await api.app.inject({ url: `/api/v1/factory-reports/unlinked?importBatchId=${batchId}`, headers: { cookie } });
  expect(result.statusCode, result.body).toBe(200);
  return result.json<{ readonly page: { readonly total: number } }>().page.total;
}

async function expectFactoryConflict(api: Client, { batch, state }: { readonly batch: { readonly id: string; readonly revision: number }; readonly state: string }) {
  const result = await api.commit(batch);
  expect(result.statusCode, result.body).toBe(409);
  expect(result.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state } } });
}

async function requireCommitted(api: Client, batch: { readonly id: string; readonly revision: number }) {
  const result = await api.commit(batch);
  expect(result.statusCode, result.body).toBe(200);
  const saved = ImportBatchSummarySchema.parse(result.json());
  expect(saved.status).toBe('committed');
  return saved;
}

async function stageFactory({ api, factoryPartyId, delivered, day }: {
  readonly api: Client; readonly factoryPartyId: string; readonly delivered: number; readonly day?: string;
}) {
  const fileId = await detect(api, factoryWorkbook(delivered));
  const template = 'factory-progress-v1';
  const response = await startFile(api, {
    fileId, template, factoryPartyId,
    ...(day === undefined ? {} : { coverageAttestationToken: signCoverage({ fileId, template, factoryPartyId, day }) }),
  });
  expect(response.statusCode, response.body).toBe(200);
  return ImportBatchSummarySchema.parse(response.json());
}
