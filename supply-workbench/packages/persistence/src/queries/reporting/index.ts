import type { GenerateWeeklyReportDeps } from '../../../../application/src/reporting/boundary.js';
import type { LocalDate } from '@sw/domain';
import { readSnapshot } from '../read-snapshot.js';
import { performanceInSnapshot } from '../performance/index.js';
import { freshnessQueries } from '../platform/index.js';
import { managementMeetingRepository } from './management-meeting.js';
import type { WeeklyReportRepository } from '../../../../application/src/ports/weekly-report-repository.js';
import { weeklyReportRepository } from '../../repositories/weekly-reports.js';
import type { AppDatabase } from '../../client.js';

export function reportingQueries(db: AppDatabase): WeeklyReportRepository {
  return weeklyReportRepository(db);
}

export function weeklyReportSnapshot(input: Parameters<typeof managementMeetingRepository>[0] & {
  readonly clock: { today(): LocalDate };
}): GenerateWeeklyReportDeps['readSnapshot'] {
  return (read) => readSnapshot(input.db, (db) => read({
    weeklyReports: reportingQueries(db),
    managementMeeting: managementMeetingRepository({ ...input, db }),
    performance: performanceInSnapshot({ ...input, db }),
    freshness: freshnessQueries(db),
  }));
}
