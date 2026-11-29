import { expect, it } from 'vitest';
import { createDb, importQueries, migrate } from '../../packages/persistence/src/index.js';
import { importRows } from '../../packages/persistence/src/schema/archive.js';

it('导入明细按批次、动作、工作表和有效问题码过滤，空页保留总数', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    const issue = { code: 'DATE_TEXT', severity: 'warning', message: '示例问题' };
    const row = {
      importBatchId: 'import-main', sheetName: '对账明细', rowNo: 10,
      raw: { source: '原始内容' }, parsed: { name: '合成品名' }, issues: [issue], action: 'create',
    };
    await handle.db.insert(importRows).values([
      { ...row, id: 'row-10-b' },
      { ...row, id: 'row-10-a' },
      { ...row, id: 'row-11', rowNo: 11 },
      { ...row, id: 'row-other-batch', importBatchId: 'import-other' },
      { ...row, id: 'row-other-sheet', sheetName: '其他页' },
      { ...row, id: 'row-other-action', action: 'skip' },
      { ...row, id: 'row-broken-issue', issues: [{ code: issue.code, severity: 'invalid', message: '坏记录' }] },
      { ...row, id: 'row-issues-object', issues: issue },
    ]);
    const queries = importQueries(handle.db);
    const filter = { importBatchId: row.importBatchId, sheet: row.sheetName, issueCode: 'DATE_TEXT', action: 'create', pageSize: 2 } as const;
    const first = await queries.listRows({ ...filter, page: 1 });
    expect(first.items.map(({ id }) => id)).toEqual(['row-10-a', 'row-10-b']);
    expect(first.items[0]).toMatchObject({ raw: row.raw, parsed: row.parsed, issues: [issue] });
    const second = await queries.listRows({ ...filter, page: 2 });
    expect(second.items.map(({ id }) => id)).toEqual(['row-11']);
    expect(second.page.total).toBe(3);
    expect(await queries.listRows({ ...filter, page: 3 })).toEqual({ items: [], page: { page: 3, pageSize: 2, total: 3 } });
  } finally {
    await handle.close();
  }
});
