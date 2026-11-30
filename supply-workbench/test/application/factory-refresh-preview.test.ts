import { expect, it } from 'vitest';
import { entityId } from '../../packages/domain/src/index.js';
import { makeStartImport } from '../../packages/application/src/imports/index.js';
import { templates } from '../../packages/importers/src/registry.js';
import { SHEETS } from '../../packages/importers/src/templates/factory-progress-v1/spec/index.js';
import { workbookReader } from '../../packages/importers/src/workbook/index.js';
import { write } from '../../packages/report-renderers/src/xlsx/writer.js';
import { aUser, createMemory, FixedClock, SequentialIds } from '../../packages/testkit/src/index.js';
import { makeCommitImport } from './commit-import-fixture.js';

type WorkbookFault = 'missing-stock' | 'invalid-stock-header' | 'invalid-schedule-header';

function factoryWorkbook(delivered: readonly number[], fault?: WorkbookFault): Uint8Array {
  const rows = delivered.map((quantity, index) => [
    'PO20260920000001', '面膜', '宜侬', String(6975853662700 + index),
    '2026-09-20', 100, quantity, 0, 100 - quantity, '否', String(70007018 + index),
  ]);
  const specs = [SHEETS.inTransit, SHEETS.shipment];
  if (fault !== 'missing-stock') specs.push(SHEETS.stock);
  if (fault === 'invalid-schedule-header') specs.push(SHEETS.schedule);
  return write({ sheets: specs.map((sheet) => {
    const hasInvalidHeader = (sheet === SHEETS.stock && fault === 'invalid-stock-header') || sheet === SHEETS.schedule;
    const header = hasInvalidHeader ? ['订单号'] : sheet.columns.map((column) => column.name);
    return { name: sheet.title, rows: [header, ...(sheet === SHEETS.inTransit ? rows : [])] };
  }) });
}

function factoryImportFixture() {
  const memory = createMemory();
  const clock = new FixedClock('2026-11-19T01:00:00.000Z');
  const actor = aUser({ roles: ['buyer'] });
  const start = makeStartImport({ uow: memory.unitOfWork, clock, ids: new SequentialIds(), files: memory.files, workbooks: workbookReader(), templates });
  const commit = makeCommitImport({ uow: memory.unitOfWork, clock });

  async function upload(quantities: readonly number[], fault?: WorkbookFault) {
    const file = await memory.files.put({ bytes: factoryWorkbook(quantities, fault), originalName: '工厂进度.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const { importBatchId } = await start({ fileId: entityId(file.sha256), template: 'factory-progress-v1', factoryPartyId: entityId('factory-yinong') }, actor);
    return importBatchId;
  }
  return { memory, upload, commit, actor };
}

it('工厂整表刷新按当前有效版本比对，改回旧值的明细仍是本次变化', async () => {
  const { memory, upload, commit, actor } = factoryImportFixture();
  const first = await upload([10, 3]);
  await commit({ importBatchId: first }, actor);
  const second = await upload([20, 3]);
  await commit({ importBatchId: second }, actor);
  const third = await upload([10, 3, 7]);
  const preview = await memory.stores.imports.listRows(third);
  expect(preview.map((row) => [row.rowNo, row.action])).toEqual([[2, 'create'], [3, 'unchanged'], [4, 'create']]);
});

it.each([
  { scenario: '缺必需的库存页签', fault: 'missing-stock' },
  { scenario: '必需的库存页签表头不完整', fault: 'invalid-stock-header' },
] as const)('工厂整表有可用在途行，但出现「$scenario」时拒绝提交并保留当前快照', async ({ fault }) => {
  const { memory, upload, commit, actor } = factoryImportFixture();
  const active = await upload([10]);
  await commit({ importBatchId: active }, actor);
  const invalid = await upload([20], fault);

  expect(await memory.stores.imports.listRows(invalid)).toMatchObject([{ sheetName: SHEETS.inTransit.title, action: 'create', skipReason: null }]);
  expect(await memory.stores.imports.get(invalid)).toMatchObject({ status: 'failed', error: expect.stringContaining('表头'), committedAt: null });
  await expect(commit({ importBatchId: invalid }, actor)).rejects.toThrow(/不允许/);
  expect(await memory.stores.imports.get(active)).toMatchObject({ status: 'committed', supersededAt: null });
});

it('工厂整表的可选排产页签表头不完整时，仍按有无可用行决定是否可提交', async () => {
  const { memory, upload, commit, actor } = factoryImportFixture();
  const noRows = await upload([], 'invalid-schedule-header');
  expect(await memory.stores.imports.get(noRows)).toMatchObject({ status: 'failed', error: expect.stringContaining('表头') });

  const usable = await upload([20], 'invalid-schedule-header');
  await commit({ importBatchId: usable }, actor);
  expect(await memory.stores.imports.get(usable)).toMatchObject({ status: 'committed', supersededAt: null });
});
