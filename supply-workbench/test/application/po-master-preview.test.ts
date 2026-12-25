import { expect, it } from 'vitest';
import { makeStartImport } from '../../packages/application/src/imports/index.js';
import { entityId } from '../../packages/domain/src/index.js';
import { REQUIRED_COLUMNS } from '../../packages/importers/src/templates/po-master-v1/columns.js';
import { templates } from '../../packages/importers/src/registry.js';
import { workbookReader } from '../../packages/importers/src/workbook/index.js';
import { anActor, createMemory, FixedClock, SequentialIds } from '../../packages/testkit/src/index.js';
import { makeCommitImport } from './commit-import-fixture.js';

function csv(qty: number) {
  const fields: Record<string, string> = {
    '采购订单号': 'PO20261101000001', '产品名称': '合成面霜', '产品条码': '2000000000001', '供应商': '合成供应商', '订单数量': String(qty), '状态': '进行中',
  };
  const headers = [...REQUIRED_COLUMNS];
  return new TextEncoder().encode([headers.join(','), headers.map((h) => fields[h] ?? '').join(',')].join('\n'));
}

it.each([10, 20])('单表旧预览数量为 %i 时不能把后来确认的 30 改回去', async (qty) => {
  const memory = createMemory();
  const actor = anActor('buyer');
  const write = { uow: memory.unitOfWork, clock: new FixedClock('2026-10-12T00:00:00.000Z') };
  const start = makeStartImport({ ...write, ids: new SequentialIds(), files: memory.files, workbooks: workbookReader(), templates });
  const commit = makeCommitImport(write);
  async function preview(quantity: number) {
    const file = await memory.files.put({ bytes: csv(quantity), originalName: 'po.csv', mime: 'text/csv' });
    return start({ fileId: entityId(file.sha256), template: 'po-master-v1' }, actor);
  }
  await commit(await preview(10), actor);
  const stale = await preview(qty);
  expect(await memory.stores.imports.listRows(stale.importBatchId)).toMatchObject([{ action: qty === 10 ? 'unchanged' : 'update' }]);
  await commit(await preview(30), actor);
  await expect(commit(stale, actor)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
  expect((await memory.stores.imports.get(stale.importBatchId)).status).toBe('parsed');
  expect(await memory.stores.orderLines.listAll?.()).toMatchObject([{ qtyOrdered: 30 }]);
  await commit(await preview(40), actor);
  expect(await memory.stores.orderLines.listAll?.()).toMatchObject([{ qtyOrdered: 40 }]);
});

it('预览只查询当前表的候选键和旧行号键，无需加载全部历史批次', async () => {
  const memory = createMemory();
  const reads: (readonly string[] | undefined)[] = [];
  const uow = {
    run: <T>(effect: Parameters<typeof memory.unitOfWork.run<T>>[0]) => memory.unitOfWork.run((tx) => effect({
      ...tx, imports: {
        ...tx.imports,
        list: async () => { throw new Error('不应加载历史批次'); },
        listCurrentPoMasterRows: async (keys) => { reads.push(keys); return []; },
      },
    })),
  };
  const start = makeStartImport({
    uow, clock: new FixedClock('2026-10-12T00:00:00.000Z'), ids: new SequentialIds(),
    files: memory.files, workbooks: workbookReader(), templates,
  });
  const file = await memory.files.put({ bytes: csv(10), originalName: 'po.csv', mime: 'text/csv' });
  const result = await start({ fileId: entityId(file.sha256), template: 'po-master-v1' }, anActor('buyer'));
  const [row] = await memory.stores.imports.listRows(result.importBatchId);
  if (row === undefined) throw new Error('未读到导入行');
  expect(reads).toEqual([['PO20261101000001|2000000000001|合成面霜#1', `${row.sheetName}:${row.rowNo}`]]);
});
