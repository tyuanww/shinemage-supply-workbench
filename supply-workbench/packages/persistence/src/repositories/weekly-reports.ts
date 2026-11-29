import { and, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { NotFoundError } from '@sw/application/errors';
import { localDate, type WeeklyReport } from '@sw/domain';
import type { WeeklyReportRepository, WeeklyReportSummary } from '../../../application/src/ports/weekly-report-repository.js';
import type { AppDatabase } from '../client.js';
import { weeklyReports } from '../schema/archive.js';
import { entityId, entityIdOrNull } from '../mappers/id.js';
import { instant } from '../mappers/time.js';

export function weeklyReportRepository(db: AppDatabase): WeeklyReportRepository {
  return {
    async get(id) {
      const found = await findReport(db, id);
      if (found === undefined) throw new NotFoundError('周报', id);
      return found;
    },
    find: (id) => findReport(db, id),
    async findCurrent(weekStart) {
      const [row] = await db.select().from(weeklyReports).where(and(eq(weeklyReports.weekStart, weekStart), isNull(weeklyReports.supersededBy))).limit(1);
      return row === undefined ? undefined : toReport(row);
    },
    list: (page) => listReports(db, page),
    async replaceCurrent(entity) {
      await db.execute(sql`select pg_advisory_xact_lock(hashtext('weekly-reports'), hashtext(${entity.weekStart}))`);
      await db.update(weeklyReports)
        .set({ supersededBy: entity.id, updatedAt: sql`greatest(${weeklyReports.updatedAt}, ${entity.updatedAt}::timestamptz)` })
        .where(and(eq(weeklyReports.weekStart, entity.weekStart), isNull(weeklyReports.supersededBy)));
      await db.insert(weeklyReports).values(entity);
    },
    async appendExport({ id, entry, at }) {
      const result = await db.execute(sql`
        update ${weeklyReports}
        set "exports" = ${weeklyReports.exports} || ${JSON.stringify([entry])}::jsonb,
            "updated_at" = greatest(${weeklyReports.updatedAt}, ${at}::timestamptz)
        where ${weeklyReports.id} = ${id}
        returning ${weeklyReports.id}
      `);
      if (result.rows.length === 0) throw new NotFoundError('周报', id);
    },
  };
}

const summaryColumns = {
  id: weeklyReports.id,
  weekStart: weeklyReports.weekStart,
  generatedAt: weeklyReports.generatedAt,
  generatedBy: weeklyReports.generatedBy,
  generatedByName: sql<string | null>`${weeklyReports.data} ->> 'generatedByName'`,
  supersededBy: weeklyReports.supersededBy,
  exports: weeklyReports.exports,
};

async function listReports(db: AppDatabase, page: Parameters<WeeklyReportRepository['list']>[0]) {
  const [rows, [total]] = await Promise.all([
    db.select(summaryColumns).from(weeklyReports)
      .orderBy(desc(weeklyReports.generatedAt), desc(weeklyReports.id))
      .limit(page.pageSize).offset((page.page - 1) * page.pageSize),
    db.select({ value: count() }).from(weeklyReports),
  ]);
  if (total === undefined) throw new Error('周报计数没有结果');
  return { items: rows.map(toSummary), total: total.value };
}

export async function hasWeeklyReportFile(db: AppDatabase, fileId: string): Promise<boolean> {
  const rows = await db.select({ id: weeklyReports.id }).from(weeklyReports)
    .where(sql`${weeklyReports.exports} @> ${JSON.stringify([{ fileId }])}::jsonb`).limit(1);
  return rows.length !== 0;
}

async function findReport(db: AppDatabase, id: string): Promise<WeeklyReport | undefined> {
  const [row] = await db.select().from(weeklyReports).where(eq(weeklyReports.id, id));
  return row === undefined ? undefined : toReport(row);
}

function toSummary(row: Pick<typeof weeklyReports.$inferSelect, 'id' | 'weekStart' | 'generatedAt' | 'generatedBy' | 'supersededBy' | 'exports'> & { generatedByName: string | null }): WeeklyReportSummary {
  return { ...row, id: entityId(row.id), generatedBy: entityId(row.generatedBy), supersededBy: entityIdOrNull(row.supersededBy), weekStart: localDate(row.weekStart), generatedAt: instant(row.generatedAt) };
}

function toReport(row: typeof weeklyReports.$inferSelect): WeeklyReport {
  return { ...row, id: entityId(row.id), generatedBy: entityId(row.generatedBy), supersededBy: entityIdOrNull(row.supersededBy), weekStart: localDate(row.weekStart), createdAt: instant(row.createdAt), updatedAt: instant(row.updatedAt), generatedAt: instant(row.generatedAt) };
}
