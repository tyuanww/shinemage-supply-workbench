import { spawnSync } from 'node:child_process';
import { hash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect } from 'vitest';
import { ProcurementCaptureSchema, ProcurementSourcePageSchema, type ProcurementComparisonManifest, type ProcurementPeriod } from '../../../../packages/contracts/src/procurement-api-evidence.js';

export type OfflineReceipt = {
  readonly directory: string;
  readonly workbook: Buffer;
  readonly receipt: unknown;
  readonly batchId: string;
  readonly readPages: () => Promise<readonly unknown[]>;
};

type VerifyInput = { readonly offline: OfflineReceipt; readonly journal: string; readonly period: ProcurementPeriod };
const names = ['scope.json', 'source.xlsx', 'receipt.json', 'pages.json', 'capture.json'] as const;
const sha256 = (body: string | Buffer) => hash('sha256', body, 'hex');

export async function verifyOfflineProcurementCommand(input: VerifyInput) {
  const kit = await prepareOfflineEvidence(input);
  const reports = await checkMatchingAndUnit(kit);
  const missing = await checkMissingApiRow(kit);
  await checkEvidenceBoundaries(kit);
  await retainSyntheticEvidence({ ...kit.files, 'scope.json': JSON.stringify(kit.manifest), ...reports, 'missing-from-api.json': missing });
}

async function prepareOfflineEvidence({ offline, journal, period }: VerifyInput) {
  const path = (name: typeof names[number]) => join(offline.directory, name);
  const register = fileURLToPath(new URL('../../../../tools/reconcile/register.mts', import.meta.url));
  const entry = fileURLToPath(new URL('../../../../scripts/reconcile-procurement-api.ts', import.meta.url));
  const pages = await offline.readPages();
  const capture = await readFile(journal, 'utf8');
  const journalEvidence = ProcurementCaptureSchema.parse(JSON.parse(capture));
  const files = { 'source.xlsx': offline.workbook, 'receipt.json': JSON.stringify(offline.receipt), 'pages.json': JSON.stringify(pages), 'capture.json': capture };
  const manifest = {
    period, periodField: 'oaSubmittedOn', keyFields: ['po', 'barcode', 'name'], scopeEvidence: 'SYNTHETIC-SCOPE-1',
    excelUnit: { value: '个', evidence: 'SYNTHETIC-UNIT-1' }, apiSource: journalEvidence.source, batchId: offline.batchId,
    workbookSha256: sha256(files['source.xlsx']), receiptSha256: sha256(files['receipt.json']),
    rowsSha256: sha256(files['pages.json']), captureSha256: sha256(files['capture.json']),
  } satisfies ProcurementComparisonManifest;
  await Promise.all([
    writeFile(path('source.xlsx'), files['source.xlsx']), writeFile(path('receipt.json'), files['receipt.json']),
    writeFile(path('pages.json'), files['pages.json']), writeFile(path('capture.json'), files['capture.json']),
  ]);
  const execute = async (scope: ProcurementComparisonManifest) => {
    await writeFile(path('scope.json'), JSON.stringify(scope));
    const child = spawnSync(process.execPath, ['--import', register, entry, ...names.map(path)], { encoding: 'utf8', timeout: 15_000 });
    expect(child.error).toBeUndefined();
    return { status: child.status, stdout: child.stdout, stderr: child.stderr };
  };
  return { path, pages, manifest, files, journalEvidence, execute };
}

type Proof = Awaited<ReturnType<typeof prepareOfflineEvidence>>;

async function checkMatchingAndUnit({ execute, manifest }: Proof) {
  const aligned = await execute(manifest);
  expect(aligned.status, aligned.stderr).toBe(0);
  expect(JSON.parse(aligned.stdout)).toMatchObject({
    aligned: true, excel: { batchId: manifest.batchId, rows: 3 }, api: { pages: 3, distinctRows: 3, replayedRows: 2 },
    differences: [], excelTotalsByUnit: { 个: 100 }, apiTotalsByUnit: { 个: 100 },
  });
  const unverified = await execute({ ...manifest, excelUnit: undefined });
  expect(unverified.status, unverified.stderr).toBe(2);
  expect(JSON.parse(unverified.stdout)).toMatchObject({
    aligned: false, differences: [2, 3, 4].map((row) => ({ kind: 'unverified_unit', excelOrigin: { sheet: '采购订单总表', row } })),
  });
  return { 'aligned.json': aligned.stdout, 'unverified-unit.json': unverified.stdout };
}

async function checkMissingApiRow({ journalEvidence, path, execute, manifest, files }: Proof): Promise<string> {
  const lastPage = journalEvidence.records.at(-1);
  if (lastPage === undefined) throw new Error('Missing synthetic final page');
  const last = ProcurementSourcePageSchema.parse(JSON.parse(lastPage.raw));
  const emptyLast = JSON.stringify({ ...last, rows: [] });
  const missingCapture = JSON.stringify({ ...journalEvidence,
    records: [...journalEvidence.records.slice(0, -1), { ...lastPage, raw: emptyLast, sha256: sha256(emptyLast) }] });
  await writeFile(path('capture.json'), missingCapture);
  const missing = await execute({ ...manifest, captureSha256: sha256(missingCapture) });
  expect(missing.status, missing.stderr).toBe(2);
  expect(JSON.parse(missing.stdout)).toMatchObject({ aligned: false,
    differences: [{ kind: 'missing_from_api', excelOrigin: { sheet: '采购订单总表', row: 4 } }] });
  await writeFile(path('capture.json'), files['capture.json']);
  return missing.stdout;
}

async function checkEvidenceBoundaries({ execute, manifest, path, files, pages }: Proof): Promise<void> {
  expect(await execute({ ...manifest, apiSource: 'synthetic-wrong-source' })).toEqual({
    status: 1, stdout: '', stderr: 'CAPTURE_SOURCE_MISMATCH\n',
  });
  await writeFile(path('source.xlsx'), 'altered content');
  expect(await execute(manifest)).toEqual({ status: 1, stdout: '', stderr: 'WORKBOOK_HASH_MISMATCH\n' });
  await writeFile(path('source.xlsx'), files['source.xlsx']);
  const missingPage = JSON.stringify(pages.slice(0, 1));
  await writeFile(path('pages.json'), missingPage);
  expect(await execute({ ...manifest, rowsSha256: sha256(missingPage) })).toEqual({
    status: 1, stdout: '', stderr: 'INCOMPLETE_RECEIPT_ROWS\n',
  });
}

async function retainSyntheticEvidence(files: Readonly<Record<string, Buffer | string>>): Promise<void> {
  const directory = process.env.SW_PROCUREMENT_OFFLINE_EVIDENCE_DIR;
  if (directory === undefined) return;
  await mkdir(directory, { mode: 0o700 });
  for (const [name, data] of Object.entries(files)) await writeFile(join(directory, name), data, { mode: 0o600 });
}
