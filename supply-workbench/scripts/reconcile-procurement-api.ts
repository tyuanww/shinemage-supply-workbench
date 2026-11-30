import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { ImportBatchSummarySchema, ImportRowViewSchema } from '../packages/contracts/src/import-views.js';
import {
  ProcurementCaptureSchema, ProcurementComparisonManifestSchema, ProcurementReceiptFieldsSchema,
  type ProcurementComparisonManifest, type ProcurementComparisonRow,
} from '../packages/contracts/src/procurement-api-evidence.js';
import { listResponseSchema } from '../packages/contracts/src/values.js';
import { PO_MASTER_SHEET_NAME } from '../packages/importers/src/templates/po-master-v1/columns.js';
import { compareProcurementRows, procurementKey } from '../tools/reconcile/procurement-api-evidence.js';

const receiptPage = listResponseSchema(ImportRowViewSchema);
type ReceiptPage = ReturnType<typeof receiptPage.parse>;
type ReceiptRow = ReturnType<typeof ImportRowViewSchema.parse>;
type ReceiptFields = ReturnType<typeof ProcurementReceiptFieldsSchema.parse>;
type Reference = {
  readonly row: ProcurementComparisonRow;
  readonly origin: { readonly sheet: string; readonly row: number; readonly orderLineId: string };
};
type Input = { readonly workbook: Uint8Array; readonly receipt: Buffer; readonly rows: Buffer; readonly capture: Buffer };

export function reconcileProcurementEvidence(manifest: ProcurementComparisonManifest, input: Input) {
  const { period, batchId } = manifest;
  if (period.from > period.through) throw new Error('INVALID_PERIOD');
  verifyEvidenceHashes(manifest, input);
  const receipt = readOriginalReceipt(manifest, input.receipt);
  const reference = parseReferenceRows({ manifest, rows: parseJson(input.rows, 'RECEIPT_ROWS'), expectedTotal: receipt.stats.rows });
  const capture = decode(ProcurementCaptureSchema, { value: parseJson(input.capture, 'API_CAPTURE'), code: 'INVALID_API_CAPTURE' });
  if (capture.source !== manifest.apiSource) throw new Error('CAPTURE_SOURCE_MISMATCH');
  const comparison = compareProcurementRows(reference.items.map(({ row }) => row), { staged: capture.records, expected: period });
  const sheetByKey = new Map(reference.items.map(({ row, origin }) => [procurementKey(row), origin]));
  return {
    period, periodField: manifest.periodField, keyFields: manifest.keyFields, scopeEvidence: manifest.scopeEvidence,
    excel: { batchId, sha256: manifest.workbookSha256, receiptSha256: manifest.receiptSha256, receiptRowsSha256: manifest.rowsSha256,
      coverage: receipt.coverage ?? null, committedAt: receipt.committedAt, rows: reference.items.length,
      rowsOutsidePeriod: reference.outsidePeriod, unitEvidence: manifest.excelUnit?.evidence ?? null },
    api: { snapshot: comparison.snapshot, sha256: manifest.captureSha256, pages: capture.records.length,
      distinctRows: comparison.distinctApiRows, replayedRows: comparison.replayedApiRows },
    aligned: comparison.aligned, excelTotalsByUnit: comparison.excelTotalsByUnit, apiTotalsByUnit: comparison.apiTotalsByUnit,
    differences: comparison.differences.map((item) => ({ ...item, excelOrigin: sheetByKey.get(item.key) ?? null })),
  };
}

function verifyEvidenceHashes(manifest: ProcurementComparisonManifest, input: Input): void {
  for (const [value, expected, code] of [
    [input.workbook, manifest.workbookSha256, 'WORKBOOK_HASH_MISMATCH'],
    [input.receipt, manifest.receiptSha256, 'RECEIPT_HASH_MISMATCH'],
    [input.rows, manifest.rowsSha256, 'RECEIPT_ROWS_HASH_MISMATCH'],
    [input.capture, manifest.captureSha256, 'CAPTURE_HASH_MISMATCH'],
  ] as const) {
    if (hash('sha256', value, 'hex') !== expected) throw new Error(code);
  }
}

function readOriginalReceipt(manifest: ProcurementComparisonManifest, bytes: Buffer) {
  const receipt = decode(ImportBatchSummarySchema, { value: parseJson(bytes, 'RECEIPT'), code: 'INVALID_RECEIPT' });
  if (receipt.id !== manifest.batchId || receipt.template !== 'po-master-v1' || receipt.status !== 'committed'
    || receipt.committedAt === null || receipt.procurementReplayOf !== undefined || receipt.file.sha256 !== manifest.workbookSha256) {
    throw new Error('RECEIPT_NOT_ORIGINAL_PUBLICATION');
  }
  return receipt;
}

function parseReferenceRows({ manifest, rows, expectedTotal }: {
  readonly manifest: ProcurementComparisonManifest; readonly rows: unknown; readonly expectedTotal: number;
}) {
  const receiptRows = readReceiptPages(rows, expectedTotal);
  assertSameReceipt(receiptRows, manifest.batchId);
  const inPeriod = receiptRows.map(item => ({
    item, fields: decode(ProcurementReceiptFieldsSchema, { value: item.parsed, code: 'INVALID_PROCUREMENT_ROW' }),
  })).filter(({ fields: { oaSubmittedOn } }) => oaSubmittedOn.value >= manifest.period.from && oaSubmittedOn.value <= manifest.period.through);
  if (inPeriod.length === 0) throw new Error('EMPTY_REFERENCE_PERIOD');
  return {
    items: inPeriod.map((record) => toReference({ ...record, unit: manifest.excelUnit?.value ?? null })),
    outsidePeriod: receiptRows.length - inPeriod.length,
  };
}

function readReceiptPages(rows: unknown, expectedTotal: number): ReceiptRow[] {
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('INCOMPLETE_RECEIPT_ROWS');
  const pages = rows.map((value: unknown) => decode(receiptPage, { value, code: 'INVALID_RECEIPT_PAGE' }));
  const size = pages[0]?.page.pageSize ?? 0;
  if (!Number.isSafeInteger(size) || size <= 0 || !Number.isSafeInteger(expectedTotal) || expectedTotal <= 0 || pages.length !== Math.ceil(expectedTotal / size)) {
    throw new Error('INCOMPLETE_RECEIPT_ROWS');
  }
  return pages.flatMap((page, index) => {
    assertPage({ page, index, size, expectedTotal });
    return page.items;
  });
}

function assertSameReceipt(rows: readonly ReceiptRow[], batchId: string): void {
  const seen = new Set<string>();
  const coordinates = new Set<number>();
  for (const item of rows) {
    if (item.importBatchId !== batchId || seen.has(item.id) || coordinates.has(item.rowNo)) {
      throw new Error('RECEIPT_ROWS_MISMATCH');
    }
    if (item.sheetName !== PO_MASTER_SHEET_NAME || !Number.isSafeInteger(item.rowNo) || item.rowNo < 2) {
      throw new Error('UNSUPPORTED_RECEIPT_ROW');
    }
    seen.add(item.id);
    coordinates.add(item.rowNo);
  }
}

function toReference({ item, fields, unit }: {
  readonly item: ReceiptRow; readonly fields: ReceiptFields; readonly unit: string | null;
}): Reference {
  if (!item.targetId || item.action === 'skip' || item.action === 'conflict') throw new Error('UNPUBLISHED_RECEIPT_ROW');
  return { row: {
    po: fields.po.value.poNorm, barcode: fields.barcodeRaw.value, name: fields.nameRaw.value,
    quantity: fields.qtyOrdered.value, unit, status: fields.statusReported.value,
  }, origin: { sheet: item.sheetName, row: item.rowNo, orderLineId: item.targetId } };
}

function assertPage({ page: { page, items }, index, size, expectedTotal }: {
  readonly page: ReceiptPage; readonly index: number; readonly size: number; readonly expectedTotal: number;
}): void {
  if (page.page !== index + 1 || page.pageSize !== size || page.total !== expectedTotal
    || items.length !== Math.min(size, expectedTotal - index * size)) throw new Error('INCOMPLETE_RECEIPT_ROWS');
}

function decode<T>(schema: { safeParse(data: unknown): { success: true; data: T } | { success: false } },
  { value, code }: { readonly value: unknown; readonly code: string }): T {
  const decoded = schema.safeParse(value);
  if (!decoded.success) throw new Error(code);
  return decoded.data;
}

function parseJson(bytes: Buffer, label: string): unknown {
  try { return JSON.parse(bytes.toString('utf8')); }
  catch { throw new Error('INVALID_' + label + '_JSON'); }
}

async function main(args: readonly string[]): Promise<void> {
  const [manifestPath, workbookPath, receiptPath, rowsPath, capturePath, ...extra] = args;
  if (manifestPath === undefined || workbookPath === undefined || receiptPath === undefined
    || rowsPath === undefined || capturePath === undefined || extra.length > 0) {
    throw new Error('INVALID_ARGUMENTS');
  }
  const [manifestBytes, workbook, receipt, rows, capture] = await Promise.all([
    readFile(manifestPath), readFile(workbookPath), readFile(receiptPath), readFile(rowsPath), readFile(capturePath),
  ]);
  const manifest = decode(ProcurementComparisonManifestSchema, { value: parseJson(manifestBytes, 'MANIFEST'), code: 'INVALID_MANIFEST' });
  const report = reconcileProcurementEvidence(manifest, { workbook, receipt, rows, capture });
  console.log(JSON.stringify(report, null, 2));
  if (!report.aligned) process.exitCode = 2;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    const message = error instanceof Error ? error.message : '';
    if (message === 'INVALID_ARGUMENTS') {
      console.error('用法：reconcile-procurement-api.ts <范围合同.json> <采购原件.xlsx> <原始发布回执.json> <回执明细页数组.json> <API留存快照.json>');
    } else {
      console.error(/^[A-Z0-9_]+$/u.test(message) ? message : '采购对账无法读取或验证输入文件。');
    }
    process.exitCode = 1;
  });
}
