import { afterAll, beforeAll, expect, it } from 'vitest';
import { ISSUE_CODES } from '../../packages/domain/src/index.js';
import { createDb, importQueries, migrate, type AppHandle } from '../../packages/persistence/src/index.js';
import { importBatches, importRows } from '../../packages/persistence/src/schema/archive.js';
import { itemCodes, partyAliases } from '../../packages/persistence/src/schema/platform.js';

const at = '2026-10-12T00:00:00.000Z';
const batchId = 'mixed-rows';
const defaults = { importBatchId: batchId, sheetName: '明细', rowNo: 42, raw: {}, parsed: {}, issues: [], action: 'unchanged' };
const dateText = { code: 'DATE_TEXT', severity: 'error', message: '日期格里是文字' };
const noYear = { code: 'DATE_NO_YEAR', severity: 'warning', message: '日期没有年份', column: '交期' };
const invalidHistory = [
  { id: 'no-file-size', template: 'bom-v1', fileMeta: { bytes: '20' }, error: '导入批次 no-file-size 没有文件大小' },
  { id: 'no-pending-links', template: 'factory-progress-v1', fileMeta: { bytes: 20, pendingLinks: '0' }, error: '代工厂批次没有待审核对照计数' },
] as const;
let handle: AppHandle;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await handle.db.insert(importBatches).values([
    ...[batchId, 'empty-batch'].map((id) => ({ id, fileMeta: { bytes: 20 }, template: 'po-master-v1' })),
    ...invalidHistory.map(({ id, fileMeta, template }) => ({ id, fileMeta, template })),
  ].map((batch) => ({
    ...batch, createdAt: at, updatedAt: at, fileId: batch.id, status: 'parsed', stats: {}, decisions: {}, createdBy: 'buyer',
  })));
  await handle.db.insert(partyAliases).values({
    id: 'known-alias', rawName: '已审核 工厂', normName: '已审核 工厂', status: 'approved', createdAt: at, updatedAt: at, seenCount: 1,
  });
  await handle.db.insert(itemCodes).values({
    id: 'known-code', codeType: 'barcode', codeRaw: 'A 1', codeNorm: 'A 1', status: 'approved', createdAt: at, updatedAt: at,
  });
  await handle.db.insert(importRows).values([
    { ...defaults, id: 'row-next', rowNo: 43, action: 'skip', issues: [noYear] },
    { ...defaults, id: 'row-1024', action: 'conflict', issues: { ...noYear, raw: '不是数组' } },
    { ...defaults, id: 'row-1023', parsed: {
      supplierRaw: { value: '跨页工厂' }, itemCodeRaw: { value: '跨页货号' }, barcodeRaw: { value: ' ａＣＭＥ ' },
    }, issues: [{ ...dateText, raw: '跨页日期' }] },
    ...Array.from({ length: 1019 }, (_, index) => ({ ...defaults, id: `row-${String(1022 - index).padStart(4, '0')}` })),
    { ...defaults, id: 'row-0003', action: 'skip', issues: [{ ...noYear, raw: '样本外' }], parsed: {
      supplierRaw: { value: '' }, itemCodeRaw: { value: '' }, barcodeRaw: { value: '　' },
    } },
    { ...defaults, id: 'row-0002', action: 'unknown', issues: [{ ...noYear, raw: 23, column: ['交期'] }], parsed: {
      supplierRaw: { value: 123 }, itemCodeRaw: { value: true }, barcodeRaw: { value: { code: '坏编码' } },
    } },
    { ...defaults, id: 'row-0001', action: 'update', issues: [{ ...noYear, raw: ' 5/7 ' }, { ...noYear, raw: '5/8' }], parsed: {
      supplierRaw: { value: '　已审核 工厂' }, itemCodeRaw: { value: ' ａＣＭＥ ' }, barcodeRaw: { value: 'Ａ　１' },
    } },
    { ...defaults, id: 'row-0000', sheetName: '采购单', action: 'create', issues: [
      { ...noYear, severity: 'invalid' }, { ...noYear, message: 1 }, { ...noYear, code: 'UNKNOWN_ISSUE' }, { ...noYear, raw: '5/6' },
    ], parsed: { supplierRaw: { value: ' 已审核  工厂 ' }, itemCodeRaw: { value: 'A  1' }, barcodeRaw: { value: 'aCME' } } },
    { ...defaults, id: 'row-first', rowNo: 41, sheetName: '采购单', action: 'conflict', parsed: {
      supplierRaw: { value: '　' }, itemCodeRaw: { value: ['坏货号'] }, barcodeRaw: '无单元格结构',
    }, issues: [{ ...dateText, raw: ' 首行日期 ' }, { ...noYear, raw: '5/5' }] },
    { ...defaults, id: 'row-other', importBatchId: 'other-batch', action: 'conflict', issues: [noYear] },
  ]);
});

afterAll(async () => {
  await handle.close();
});

it('详情跨页汇总同号明细，按行号、ID 和行内顺序保留每类前五个问题样本', async () => {
  const detail = await importQueries(handle.db).getBatch({ importBatchId: batchId });
  expect(detail.stats).toEqual({
    rows: 1027,
    byAction: { create: 1, update: 1, unchanged: 1020, conflict: 2, skip: 2 },
    byIssue: issueCounts({ DATE_NO_YEAR: 7, DATE_TEXT: 2 }),
    pendingAliases: 2,
    pendingCodes: 3,
    pendingLinks: 0,
  });
  expect(detail.unresolvedConflicts).toBe(2);
  expect(detail.issueGroups).toEqual([
    { code: 'DATE_TEXT', severity: 'warning', count: 2, availableDecisions: [], samples: [
      { sheet: '采购单', rowNo: 41, column: null, raw: ' 首行日期 ' },
      { sheet: '明细', rowNo: 42, column: null, raw: '跨页日期' },
    ] },
    { code: 'DATE_NO_YEAR', severity: 'warning', count: 7, availableDecisions: ['fill_file_year', 'keep_null'], samples: [
      { sheet: '采购单', rowNo: 41, column: '交期', raw: '5/5' },
      { sheet: '采购单', rowNo: 42, column: '交期', raw: '5/6' },
      { sheet: '明细', rowNo: 42, column: '交期', raw: ' 5/7 ' },
      { sheet: '明细', rowNo: 42, column: '交期', raw: '5/8' },
      { sheet: '明细', rowNo: 42, column: null, raw: null },
    ] },
  ]);
});

it('空批次返回完整的零值统计和空问题分组', async () => {
  const detail = await importQueries(handle.db).getBatch({ importBatchId: 'empty-batch' });
  expect(detail.stats).toEqual({
    rows: 0, byAction: { create: 0, update: 0, unchanged: 0, conflict: 0, skip: 0 }, byIssue: issueCounts({}),
    pendingAliases: 0, pendingCodes: 0, pendingLinks: 0,
  });
  expect(detail.unresolvedConflicts).toBe(0);
  expect(detail.issueGroups).toEqual([]);
});

it.each(invalidHistory)('历史批次 $id 校验必要的数字字段', async ({ template, error }) => {
  await expect(importQueries(handle.db).listBatches({ template })).rejects.toThrow(error);
});

function issueCounts(nonzero: Readonly<Partial<Record<(typeof ISSUE_CODES)[number], number>>>) {
  return Object.fromEntries(ISSUE_CODES.map((code) => [code, nonzero[code] ?? 0]));
}
