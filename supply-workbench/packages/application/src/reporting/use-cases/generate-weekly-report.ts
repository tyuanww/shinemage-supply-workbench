import { weekStart, type EntityId, type LocalDate, type WeeklyReport as StoredReport } from '@sw/domain';
import type { GenerateWeeklyReport, GenerateWeeklyReportDeps, WeeklyReportSources } from '../boundary.js';
import { MANAGEMENT_MEETING_STORES, meetingPeriod, type ManagementMeetingRepository, type ManagementMeetingSnapshot } from '../management-meeting.js';
import type { WeeklyReportData } from '../views.js';
import type { Actor } from '../../shared/actor.js';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { ValidationFailedError } from '../../shared/errors.js';
import { assembleWeeklyReport, previousWeek, weekEnd } from '../policies/assemble-weekly-report.js';
import { packWeekly, unpackWeekly } from '../policies/stored-weekly.js';

export const makeGenerateWeeklyReport =
  (deps: GenerateWeeklyReportDeps): GenerateWeeklyReport =>
  async (input, actor) => {
    authorize(actor, 'reports.generate');
    if (weekStart(input.weekStart) !== input.weekStart) throw new ValidationFailedError('周报必须从周一开始');
    const data = await deps.readSnapshot((sources) => assemble(sources, input.weekStart));
    const at = deps.clock.now();
    const id = deps.ids.next();
    await deps.uow.run(async (tx) => {
      await tx.weeklyReports.replaceCurrent(frozen({ id, start: input.weekStart, actor, at, data }));
      await tx.audit.record(auditOf({ action: 'report.generate', subject: { id }, ctx: { actor, at, entity: '周报' } }));
    });
    return { reportId: id };
  };

async function meetingSnapshots(repository: Pick<ManagementMeetingRepository, 'load'>, start: LocalDate): Promise<readonly ManagementMeetingSnapshot[]> {
  const snapshots: ManagementMeetingSnapshot[] = [];
  for (const store of MANAGEMENT_MEETING_STORES) snapshots.push(await repository.load(meetingPeriod({ store, weekStart: start })));
  return snapshots;
}

async function assemble(sources: WeeklyReportSources, start: LocalDate) {
  const facts = await sources.performance.load({ from: start, to: weekEnd(start) }, 'metrics');
  const freshness = await sources.freshness.load();
  const previous = await sources.weeklyReports.findCurrent(previousWeek(start));
  const data = assembleWeeklyReport({
    weekStart: start,
    facts: { ...facts, kpi: { ...facts.kpi, from: start, to: weekEnd(start) } },
    previous: readReport(previous?.data),
    sources: freshness.sources,
  });
  if (sources.managementMeeting === undefined) return data;
  return { ...data, managementMeeting: await meetingSnapshots(sources.managementMeeting, start) };
}

function readReport(data: unknown): WeeklyReportData | null {
  return unpackWeekly(data)?.report ?? null;
}

function frozen(input: { readonly id: EntityId; readonly start: LocalDate; readonly actor: Actor; readonly at: string; readonly data: WeeklyReportData }): StoredReport & { readonly supersededBy: null } {
  return {
    id: input.id,
    createdAt: input.at,
    updatedAt: input.at,
    weekStart: input.start,
    generatedAt: input.at,
    generatedBy: input.actor.id,
    data: structuredClone(packWeekly({ report: input.data, generatedByName: input.actor.name })),
    dataWatermark: input.data.notes.sources,
    exports: [],
    supersededBy: null,
  };
}
