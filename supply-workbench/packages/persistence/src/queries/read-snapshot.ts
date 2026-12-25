import type { AppDatabase } from '../client.js';

export function readSnapshot<T>(db: AppDatabase, read: (session: AppDatabase) => Promise<T>): Promise<T> {
  return db.transaction(read, {
    isolationLevel: 'repeatable read', accessMode: 'read only',
  });
}
