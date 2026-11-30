import { DataSourcesResponseSchema, FreshnessResponseSchema, ImportBatchSummarySchema } from '@sw/contracts';
import type { FactoryReportRevision } from '@sw/domain';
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
    expect(currentSaved.factoryReceipt).toEqual({ publishedRows: 1, pendingRows: 1 });
    const old = await stageFactory({ api, factoryPartyId, delivered: 10, day: '2026-11-12' });
    expect(old.source).toMatchObject({ reportDay: '2026-11-12', isArchivePreview: true });
    const archived = await requireCommitted(api, old);
    expect(archived.source).toMatchObject({ reportDay: '2026-11-12', historyOnly: true, supersededAt: expect.any(String) });
    expect(archived.factoryReceipt).toEqual({ publishedRows: 0, pendingRows: 0 });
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
    await expectFactoryDataSource(api, { batchId: current.id, reportDay: '2026-11-19' });

    const duplicate = await stageFactory({ api, factoryPartyId, delivered: 10, day: '2026-11-12' });
    const replay = await api.commit(duplicate);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toMatchObject({ status: 'discarded', source: { replayOf: old.id } });
    expect(ImportBatchSummarySchema.parse(replay.json()).factoryReceipt).toBeUndefined();
    const next = await stageFactory({ api, factoryPartyId, delivered: 30, day: '2026-11-26' });
    expect((await requireCommitted(api, next)).source).toMatchObject({ reportDay: '2026-11-26', supersededAt: null });
    expect((await imports.get(current.id)).supersededAt).not.toBeNull();
    expect(await pendingSize(api, { cookie: reviewer, batchId: old.id })).toBe(0);
    expect((await readBatch(api, current.id)).factoryReceipt).toEqual({ publishedRows: 1, pendingRows: 0 });
  } finally {
    await close();
  }
});

it('无发布记录的旧版已提交工作簿保留解析行，回执统计为零', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const preview = await stageFactory({ api, factoryPartyId: 'factory-legacy-file-only', delivered: 30 });
    const imports = importBatchRepository(handle.db);
    const batch = await imports.get(preview.id);
    await imports.save({ ...batch, status: 'committed', sourceKey: null, committedAt: batch.createdAt, committedBy: batch.createdBy });
    expect(await readBatch(api, preview.id)).toMatchObject({
      status: 'committed', file: { originalName: 'factory.xlsx' }, stats: { rows: 1 },
      factoryReceipt: { publishedRows: 0, pendingRows: 0 },
    });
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
    await expectFactoryDataSource(api, { batchId: legacy.id, reportDay: null });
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
      { ...claims, revision: { ...revisionOf('invalid-previous'), reason: '' } },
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

it('获准修订替换同日当前完整快照并留下批准依据，原样重传只复用回执', async () => {
  const { app, handle, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const factoryPartyId = 'factory-approved-revision';
    const base = { api, factoryPartyId, day: '2026-11-19' };
    const current = await stageFactory({ ...base, delivered: 30 });
    const other = await stageFactory({ ...base, factoryPartyId: 'other-approved-revision', delivered: 70 });
    await requireCommitted(api, current);
    await requireCommitted(api, other);
    const wrongScope = await stageFactory({ ...base, delivered: 35, revision: revisionOf(other.id) });
    await expectFactoryConflict(api, { batch: wrongScope, state: 'factory_report_revision_changed' });
    const approval = revisionOf(current.id);
    const sameBytes = await stageFactory({ ...base, delivered: 30, revision: approval });
    await expectFactoryConflict(api, { batch: sameBytes, state: 'factory_report_revision_no_change' });
    const candidate = await stageFactory({ ...base, delivered: 45, revision: approval });
    expect(candidate.source).toMatchObject({ revisionApproval: approval });
    const revised = await requireCommitted(api, candidate);
    await expectFactoryDataSource(api, { batchId: revised.id, reportDay: '2026-11-19' });
    const imports = importBatchRepository(handle.db);
    expect((await imports.get(current.id)).supersededAt).toEqual(revised.committedAt);
    expect((await imports.get(other.id)).supersededAt).toBeNull();
    const reviewer = await loginAs(app, 'reviewer');
    expect(await pendingSize(api, { cookie: reviewer, batchId: current.id })).toBe(0);
    expect(await pendingSize(api, { cookie: reviewer, batchId: revised.id })).toBe(1);
    await expectRevisionAudit(api, { id: revised.id, approval });

    const duplicate = await stageFactory({ ...base, delivered: 45, revision: approval });
    const replay = await api.commit(duplicate);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json()).toMatchObject({ status: 'discarded', source: { replayOf: revised.id } });
    const revert = await stageFactory({ ...base, delivered: 30, revision: revisionOf(revised.id) });
    expect((await requireCommitted(api, revert)).source).toMatchObject({ supersededAt: null });
    expect((await imports.get(revised.id)).supersededAt).not.toBeNull();
  } finally {
    await close();
  }
});

it('旧期修订只更新该期历史，过期的修订决定返回冲突', async () => {
  const { app, handle, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const base = { api, factoryPartyId: 'factory-historical-revision', day: '2026-11-12' };
    const current = await stageFactory({ ...base, day: '2026-11-19', delivered: 30 });
    const currentSaved = await requireCommitted(api, current);
    const history = await stageFactory({ ...base, delivered: 10 });
    await requireCommitted(api, history);
    const approval = revisionOf(history.id);
    const first = await stageFactory({ ...base, delivered: 15, revision: approval });
    const stale = await stageFactory({ ...base, delivered: 20, revision: approval });
    expect((await requireCommitted(api, first)).source).toMatchObject({ historyOnly: true, revisionApproval: approval });
    await expectFactoryConflict(api, { batch: stale, state: 'factory_report_revision_changed' });
    const imports = importBatchRepository(handle.db);
    const reports = factoryReportRepository(handle.db);
    expect(await imports.get(current.id)).toMatchObject({ supersededAt: null });
    expect(await imports.get(stale.id)).toMatchObject({ status: 'parsed', committedAt: null });
    for (const [batchId, quantity] of [[history.id, 10], [first.id, 15]] as const) {
      const [row] = await imports.listRows(batchId);
      expect(row).toMatchObject({ parsed: { qtyDeliveredFactory: { value: quantity } } });
      expect(await reports.find(`${row?.id}:report`)).toBeUndefined();
    }
    const freshness = await app.inject({ url: '/api/v1/meta/freshness', headers: { cookie: api.cookie } });
    expect(FreshnessResponseSchema.parse(freshness.json()).sources).toContainEqual(expect.objectContaining({
      factoryPartyId: base.factoryPartyId, lastCommittedAt: currentSaved.committedAt,
    }));
  } finally {
    await close();
  }
});

function revisionOf(replacesBatchId: string): FactoryReportRevision {
  return { replacesBatchId, approvedBy: '合成批准人', reason: '修正出货统计', evidenceRef: 'SYNTHETIC-APPROVAL-42' };
}

async function expectFactoryDataSource(api: Client, { batchId, reportDay }: {
  readonly batchId: string; readonly reportDay: string | null;
}) {
  const cookie = await loginAs(api.app, 'admin');
  const response = await api.app.inject({ url: '/api/v1/settings/data-sources', headers: { cookie } });
  expect(response.statusCode, response.body).toBe(200);
  const { sources } = DataSourcesResponseSchema.parse(response.json());
  const publication = sources.find(({ template }) => template === 'factory-progress-v1')?.lastPublication;
  expect(publication).toMatchObject({ batchId });
  if (reportDay === null) expect(publication).not.toHaveProperty('reportDay');
  else expect(publication).toHaveProperty('reportDay', reportDay);
}

async function expectRevisionAudit(api: Client, { id, approval }: { readonly id: string; readonly approval: FactoryReportRevision }) {
  const admin = await loginAs(api.app, 'admin');
  const response = await api.app.inject({ url: `/api/v1/audit?entityId=${id}`, headers: { cookie: admin } });
  expect(response.statusCode, response.body).toBe(200);
  const { items } = response.json<{ readonly items: readonly { readonly action: string }[] }>();
  expect(items.filter(({ action }) => action === 'import.commit')).toMatchObject([
    { after: { fileMeta: { factoryRevision: { ...approval, issuer: 'synthetic-test' } } } },
  ]);
}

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

async function readBatch(api: Client, batchId: string) {
  const response = await api.app.inject({ url: '/api/v1/imports/' + batchId, headers: { cookie: api.cookie } });
  expect(response.statusCode, response.body).toBe(200);
  return ImportBatchSummarySchema.parse(response.json());
}

async function stageFactory({ api, factoryPartyId, delivered, day, revision }: {
  readonly api: Client; readonly factoryPartyId: string; readonly delivered: number; readonly day?: string; readonly revision?: FactoryReportRevision;
}) {
  const fileId = await detect(api, factoryWorkbook(delivered));
  const template = 'factory-progress-v1';
  const response = await startFile(api, {
    fileId, template, factoryPartyId,
    ...(day === undefined ? {} : { coverageAttestationToken: signCoverage({
      fileId, template, factoryPartyId, day, ...(revision === undefined ? {} : { revision }),
    }) }),
  });
  expect(response.statusCode, response.body).toBe(200);
  return ImportBatchSummarySchema.parse(response.json());
}
