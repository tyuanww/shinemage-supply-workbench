import type { SqlExec } from './client.js';
import { appliedMigrations, latestMigrationOf, LATEST_MIGRATION, MIGRATION_IDS } from './migrate.js';

export type DatabaseHealth = { readonly ok: boolean; readonly db: 'up' | 'down'; readonly migration: string };

export async function databaseHealth(exec: SqlExec): Promise<DatabaseHealth> {
  try {
    return await readHealth(exec);
  } catch {
    return { ok: false, db: 'down', migration: 'unknown' };
  }
}

export async function assertDatabaseReady(exec: SqlExec): Promise<void> {
  const health = await readHealth(exec).catch((cause: unknown) => {
    throw new Error(`无法读取数据库迁移记录，应用要求完整迁移至 ${LATEST_MIGRATION}`, { cause });
  });
  if (!health.ok) {
    throw new Error(`数据库迁移集合与应用版本不匹配。应用最新迁移 ${LATEST_MIGRATION}，数据库最新已识别迁移 ${health.migration}`);
  }
}

async function readHealth(exec: SqlExec): Promise<DatabaseHealth> {
  return healthOf(new Set(await appliedMigrations(exec)));
}

function healthOf(applied: ReadonlySet<string>): DatabaseHealth {
  const migration = latestMigrationOf(applied);
  if (migration === undefined) return { ok: false, db: 'down', migration: 'none' };
  return { ok: isComplete(applied), db: 'up', migration };
}

function isComplete(applied: ReadonlySet<string>): boolean {
  return applied.size === MIGRATION_IDS.length && MIGRATION_IDS.every((id) => applied.has(id));
}
