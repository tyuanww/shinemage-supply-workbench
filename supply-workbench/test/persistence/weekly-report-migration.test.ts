import { expect, it } from 'vitest';
import { localDate } from '../../packages/domain/src/index.js';
import { createDb } from '../../packages/persistence/src/client.js';
import { MIGRATIONS, migrate } from '../../packages/persistence/src/migrate.js';
import { weeklyReportRepository } from '../../packages/persistence/src/repositories/weekly-reports.js';
import { weeklyReports } from '../../packages/persistence/src/schema/archive.js';

const WEEK = localDate('2026-11-02');
const EMBEDDED = { format: 'feishu', fileId: null, docUrl: 'https://example.test/report' };
const FILE = { format: 'xlsx', fileId: 'synthetic-weekly-file', docUrl: null };

it('迁移保留所有周报，并合并旧导出记录、修复重复当前版本', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    const before = MIGRATIONS.filter(({ id }) => id < '0032_weekly_report_integrity');
    await migrate(handle, before);
    await seedLegacyReports(handle.db);
    await migrate(handle);
    const reports = weeklyReportRepository(handle.db);
    expect((await reports.findCurrent(WEEK))?.id).toBe('current-new');
    expect((await reports.get('current-old')).supersededBy).toBe('current-new');
    expect((await reports.get('historical')).supersededBy).toBe('current-old');
    expect((await reports.get('current-new')).exports).toEqual([EMBEDDED, FILE]);
    expect((await reports.get('current-new')).data).toEqual({ report: {}, generatedByName: '经理' });
    expect((await reports.list({ page: 1, pageSize: 10 })).total).toBe(3);
  } finally {
    await handle.close();
  }
});

async function seedLegacyReports(db: Awaited<ReturnType<typeof createDb>>['db']): Promise<void> {
  const legacy = (id: string, generatedAt: string) => ({
    id, generatedAt, weekStart: WEEK, createdAt: generatedAt, updatedAt: generatedAt,
    generatedBy: 'manager', dataWatermark: [],
    data: { report: {}, generatedByName: '经理', exports: [EMBEDDED] },
    exports: [EMBEDDED, FILE],
  });
  await db.insert(weeklyReports).values([
    { ...legacy('historical', '2026-11-02T00:00:00Z'), supersededBy: 'current-old' },
    legacy('current-old', '2026-11-03T00:00:00Z'),
    legacy('current-new', '2026-11-04T00:00:00Z'),
  ]);
}
