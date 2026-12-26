import {
  activeAdminActor,
  makeCreateUser,
  makeDiscardStaleImports,
  makeGetFreshness,
  makeGetSettings,
  makeListAuditEntries,
  makeListDataSources,
  makeListUsers,
  makeReadStoredFile,
  makeUpdateSettings,
  makeUpdateUser,
  type ReadStoredFileDeps,
} from '@sw/application';
import {
  auditQueries,
  auditRepository,
  createUnitOfWork,
  databaseHealth,
  freshnessQueries,
  hasActiveDeliveryNoteFile,
  hasVisibleProductImageFile,
  hasWeeklyReportFile,
  importBatchRepository,
  latestDataSourcePublications,
  requireDatabase,
  settingsRepository,
  userRepository,
  type AppDatabase,
  type SqlExec,
} from '@sw/persistence';
import type { PlatformApi } from '../http/platform-api.js';
import { composeReporting } from './reporting.js';
import { platformTriggers, type JobTrigger } from '../jobs/runner.js';
import { systemClock } from '../system/clock.js';
import { systemIds } from '../system/ids.js';

export function platformHealth(exec: SqlExec): ReturnType<typeof databaseHealth> {
  return databaseHealth(exec);
}

export function composePlatform(input: { readonly db: AppDatabase; readonly timeZone: string; readonly weeklyCron: string | null; readonly files: ReadStoredFileDeps['files']; readonly health: PlatformApi['health'] }): { readonly api: PlatformApi; readonly triggers: JobTrigger[] } {
  const clock = systemClock(input.timeZone);
  const ids = systemIds();
  const users = userRepository(input.db);
  const settings = settingsRepository(input.db);
  const freshness = freshnessQueries(input.db);
  const uow = createUnitOfWork(input.db, (tx) => stores(requireDatabase(tx)));
  const write = { uow, clock, ids };
  const discardStaleImports = makeDiscardStaleImports({ uow, clock, timeZone: input.timeZone });
  return {
    api: {
      health: input.health,
      getSettings: makeGetSettings({ settings }),
      updateSettings: makeUpdateSettings({ ...write, settings }),
      listUsers: makeListUsers({ users }),
      createUser: makeCreateUser(write),
      updateUser: makeUpdateUser(write),
      listAudit: makeListAuditEntries({ audit: auditQueries(input.db) }),
      getFreshness: makeGetFreshness({ freshness }),
      listDataSources: makeListDataSources({ latestPublications: latestDataSourcePublications(input.db) }),
      files: { read: makeReadStoredFile({
        files: input.files,
        hasProductImage: (id) => hasVisibleProductImageFile(input.db, id),
        hasWeeklyReport: (id) => hasWeeklyReportFile(input.db, id),
        hasDeliveryNote: (id) => hasActiveDeliveryNoteFile(input.db, id),
      }) },
    },
    triggers: platformTriggers({
      weeklyCron: input.weeklyCron,
      today: () => clock.today(),
      discardStale: async () => {
        const actor = await activeAdminActor(users);
        await discardStaleImports({}, actor);
      },
      generateWeekly: (weekStart) => composeReporting({ db: input.db, timeZone: input.timeZone, secret: 'schedule' }).generateScheduled(weekStart),
    }),
  };
}

function stores(db: AppDatabase) {
  return {
    users: userRepository(db),
    settings: settingsRepository(db),
    audit: auditRepository(db),
    imports: importBatchRepository(db),
  };
}
