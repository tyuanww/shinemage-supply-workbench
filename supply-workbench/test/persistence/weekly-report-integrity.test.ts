import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { entityId, localDate } from '../../packages/domain/src/index.js';
import { createDb, weeklyReportRepository, type AppDatabase } from '../../packages/persistence/src/index.js';
import { requireDatabase } from '../../packages/persistence/src/require-database.js';
import { migrate } from '../../packages/persistence/src/migrate.js';

const at = '2026-10-12T00:00:00.000Z';
const monday = localDate('2026-10-12');
const doc = { format: 'feishu', fileId: null, docUrl: 'https://example.com/weekly' } as const;
const pdf = { format: 'pdf', fileId: 'synthetic-pdf-file', docUrl: null } as const;
const url = process.env.SW_PG_URL;

function report(id: string, weekStart = monday) {
  return {
    id: entityId(id), weekStart, createdAt: at, updatedAt: at, generatedAt: at, generatedBy: entityId('manager'),
    data: { report: { frozen: true }, generatedByName: '采购经理' },
    dataWatermark: {}, exports: [], supersededBy: null,
  };
}

it.skipIf(url === undefined)('真实 PostgreSQL 并发生成只留一个当前版本，替代期间的导出和发布均保留', async () => {
  if (url === undefined) throw new Error('测试库未配置');
  const handle = await createDb({ driver: 'pg', url });
  const first = report(randomUUID(), localDate('2099-04-06'));
  const second = report(randomUUID(), first.weekStart);
  const third = report(randomUUID(), first.weekStart);
  try {
    await migrate(handle);
    const repo = weeklyReportRepository(handle.db);
    await Promise.all([replace(handle.db, first), replace(handle.db, second)]);
    const previous = await repo.findCurrent(first.weekStart);
    expect(previous?.id).toBeDefined();
    if (previous === undefined) throw new Error('并发生成未保存当前版本');
    const older = previous.id === first.id ? second : first;
    expect((await repo.get(older.id)).supersededBy).toBe(previous.id);
    await Promise.all([
      replace(handle.db, third),
      repo.appendExport({ id: previous.id, entry: pdf, at }),
      repo.appendExport({ id: previous.id, entry: doc, at }),
    ]);
    expect((await repo.findCurrent(first.weekStart))?.id).toBe(third.id);
    expect(await repo.get(previous.id)).toMatchObject({
      data: previous.data,
      supersededBy: third.id,
      exports: expect.arrayContaining([pdf, doc]),
    });
  } finally {
    try {
      await handle.exec(`delete from weekly_reports where id in ('${first.id}', '${second.id}', '${third.id}')`);
    } finally {
      await handle.close();
    }
  }
}, 15_000);

function replace(db: AppDatabase, row: ReturnType<typeof report>) {
  return db.transaction((tx) => weeklyReportRepository(requireDatabase(tx)).replaceCurrent(row));
}
