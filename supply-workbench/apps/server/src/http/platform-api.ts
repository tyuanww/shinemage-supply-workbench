import type {
  CreateUser,
  GetFreshness,
  GetSettings,
  ListAuditEntries,
  ListDataSources,
  ListUsers,
  ReadStoredFile,
  UpdateSettings,
  UpdateUser,
} from '@sw/application';
import type { SessionUser } from '@sw/contracts';

export type PlatformApi = {
  readonly health: () => Promise<{ readonly ok: boolean; readonly db: 'up' | 'down'; readonly migration: string }>;
  readonly getSettings: GetSettings;
  readonly updateSettings: UpdateSettings;
  readonly listUsers: ListUsers;
  readonly createUser: CreateUser;
  readonly updateUser: UpdateUser;
  readonly listAudit: ListAuditEntries;
  readonly listDataSources: ListDataSources;
  readonly getFreshness: GetFreshness;
  readonly files: { readonly read: ReadStoredFile };
};

export type Actor = SessionUser;
