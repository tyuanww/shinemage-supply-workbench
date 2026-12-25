import type { AppDatabase } from './client.js';

export function requireDatabase(tx: unknown): AppDatabase {
  if (!hasQueryApi(tx)) throw new Error('事务不是数据库');
  return databaseOf(tx);
}

function hasQueryApi(tx: unknown): tx is { readonly insert: unknown; readonly select: unknown } {
  return typeof tx === 'object' && tx !== null && 'insert' in tx && 'select' in tx;
}

function databaseOf(tx: { readonly insert: unknown; readonly select: unknown }): AppDatabase {
  return tx as AppDatabase;
}
