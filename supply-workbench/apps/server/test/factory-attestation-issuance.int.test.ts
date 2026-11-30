import { spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DataSourcesResponseSchema, ImportBatchSummarySchema } from '@sw/contracts';
import type { FactoryReportRevision } from '@sw/domain';
import { expect, it } from 'vitest';
import { coverageAttestation, detect, factoryWorkbook, startFile, type FactoryImportClient } from './helpers/factory-import.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';
import { loginAs } from './helpers/server.js';

const template = 'factory-progress-v1';
const factoryPartyId = 'factory-attestation-issuance';
const day = '2026-11-19';
const register = fileURLToPath(new URL('../../../tools/reconcile/register.mts', import.meta.url));
const entry = fileURLToPath(new URL('../../../scripts/issue-factory-report-attestation.ts', import.meta.url));
const base = { attestationId: 'synthetic-factory-initial', issuer: 'synthetic-test', factoryPartyId, factoryReportDay: day };

it('以真实 XLSX 签发后发布整期和修订，回读当前来源并保留批准依据', async () => {
  const { app, handle, uploadDir, close } = await openProcurementImport({ coverageAttestation });
  try {
    const api = await procurementImportClient(app, handle);
    const first = await publish(api, { workbook: await prepareFiles(uploadDir, 30), approval: base });
    const factoryRevision = { replacesBatchId: first.id, approvedBy: '合成批准人', reason: '修正出货统计', evidenceRef: 'SYNTHETIC-IR03-ISSUANCE' };
    const revised = await publish(api, { workbook: await prepareFiles(uploadDir, 45),
      approval: { ...base, attestationId: 'synthetic-factory-revision', factoryRevision } });
    expect(revised.source).toMatchObject({ reportDay: day, revisionApproval: factoryRevision });
    const cookie = await loginAs(app, 'admin');
    const settings = await app.inject({ url: '/api/v1/settings/data-sources', headers: { cookie } });
    expect(settings.statusCode).toBe(200);
    expect(DataSourcesResponseSchema.parse(settings.json()).sources).toContainEqual(expect.objectContaining({
      template, lastPublication: expect.objectContaining({ batchId: revised.id, reportDay: day }),
    }));
    const audit = await app.inject({ url: `/api/v1/audit?entityId=${revised.id}`, headers: { cookie } });
    expect(audit.statusCode).toBe(200);
    expect(audit.json()).toMatchObject({ items: expect.arrayContaining([expect.objectContaining({
      action: 'import.commit', after: expect.objectContaining({ fileMeta: expect.objectContaining({
        factoryRevision: { ...factoryRevision, issuer: base.issuer },
      }) }),
    })]) });
  } finally {
    await close();
  }
});

it('原件或签收记录无法核对时不输出声明', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sw-signer-'));
  try {
    const workbook = await prepareFiles(directory, 30);
    const approval = { ...base, payloadSha256: hash('sha256', workbook.bytes, 'hex') };
    const cases = [
      { data: { ...approval, payloadSha256: '0'.repeat(64) }, message: /SHA-256/u },
      { data: { ...approval, issuer: 'unlisted-synthetic' }, message: /批准名单/u },
      { data: { ...approval, factoryReportDay: '2026-11-31' }, message: /factoryReportDay/u },
      { data: { ...approval, coverage: 'partial' }, message: /审批文件字段/u },
      { data: { ...approval, factoryRevision: { replacesBatchId: 'base', approvedBy: '合成批准人', reason: '修订', evidenceRef: ' ' } }, message: /factoryRevision/u },
    ];
    for (const { data, message } of cases) {
      const result = await issue(workbook, { data });
      expect(result.status).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toMatch(message);
    }
    const missingSecret = await issue(workbook, { data: approval, secret: '' });
    expect(missingSecret.status).toBe(1);
    expect(missingSecret.stdout).toBe('');
    expect(missingSecret.stderr).toMatch(/HMAC_SECRET/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

type Workbook = Awaited<ReturnType<typeof prepareFiles>>;
type Approval = typeof base & { readonly factoryRevision?: FactoryReportRevision };

async function prepareFiles(directory: string, delivered: number) {
  const workbookFile = join(directory, 'synthetic-factory.xlsx');
  const approvalFile = join(directory, 'synthetic-attestation.json');
  const bytes = factoryWorkbook(delivered);
  await writeFile(workbookFile, bytes);
  return { workbookFile, approvalFile, bytes };
}

async function issue(workbook: Workbook, { data, secret = coverageAttestation.secret }: { readonly data: unknown; readonly secret?: string }) {
  await writeFile(workbook.approvalFile, JSON.stringify(data));
  const child = spawnSync(process.execPath, ['--import', register, entry, workbook.approvalFile, workbook.workbookFile], {
    encoding: 'utf8', timeout: 15_000,
    env: { ...process.env, IMPORT_COVERAGE_HMAC_SECRET: secret, IMPORT_COVERAGE_ALLOWED_ISSUERS: coverageAttestation.issuers.join(',') },
  });
  expect(child.error).toBeUndefined();
  return child;
}

async function publish(api: FactoryImportClient, { workbook, approval }: { readonly workbook: Workbook; readonly approval: Approval }) {
  const fileId = await detect(api, workbook.bytes);
  const result = await issue(workbook, { data: { ...approval, payloadSha256: fileId } });
  expect(result.status, result.stderr).toBe(0);
  const payload = { fileId, template, factoryPartyId, coverageAttestationToken: result.stdout.trim() };
  const wrongScope = await startFile(api, { ...payload, factoryPartyId: 'other-issuance-factory' });
  expect(wrongScope.statusCode, wrongScope.body).toBe(400);
  const preview = await startFile(api, payload);
  expect(preview.statusCode, preview.body).toBe(200);
  const repeated = await startFile(api, payload);
  expect(repeated.statusCode, repeated.body).toBe(400);
  expect(repeated.body).toContain('导入覆盖声明已使用');
  const response = await api.commit(ImportBatchSummarySchema.parse(preview.json()));
  expect(response.statusCode, response.body).toBe(200);
  const receipt = ImportBatchSummarySchema.parse(response.json());
  expect(receipt.status).toBe('committed');
  return receipt;
}
