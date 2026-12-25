import { sql } from 'drizzle-orm';
import type { AppDatabase } from '../client.js';

const commitKey = sql`hashtext('supply'), hashtext('po-master-commit')`;

export async function lockPoCommit(db: AppDatabase): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock(${commitKey})`);
}

export async function lockAgainstPoCommit(db: AppDatabase): Promise<void> {
  await db.execute(sql`select pg_advisory_xact_lock_shared(${commitKey})`);
}
