import { NotFoundError, OrderLineLockBusy } from '@sw/application/errors';
import { eq, inArray, type SQL } from 'drizzle-orm';
import type { AppDatabase } from '../client.js';
import { orderLines } from '../schema/orders.js';
import { importWriteChunks } from './import-write-chunks.js';
import { postgresErrorCode } from './unique-violation.js';

type LockOptions = { readonly skipLocked: true } | { readonly noWait: true };
type SelectLockedRows<Row> = (condition: SQL, options: LockOptions) => PromiseLike<readonly Row[]>;

export function lockImportRows(db: AppDatabase, ids: readonly string[]): Promise<readonly (typeof orderLines.$inferSelect)[]> {
  return lockRows(ids, (condition, options) =>
    db.select().from(orderLines).where(condition).orderBy(orderLines.id).for('update', options));
}

export async function lockImportTargets(db: AppDatabase, ids: readonly string[]): Promise<void> {
  await lockRows(ids, (condition, options) =>
    db.select({ id: orderLines.id }).from(orderLines).where(condition).orderBy(orderLines.id).for('update', options));
}

async function lockRows<Row extends { readonly id: string }>(ids: readonly string[], select: SelectLockedRows<Row>): Promise<readonly Row[]> {
  const locked: Row[] = [];
  for (const chunk of importWriteChunks(ids.map((id) => ({ id })))) {
    const rows = await select(inArray(orderLines.id, chunk.map(({ id }) => id)), { skipLocked: true });
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const { id } of chunk) {
      locked.push(byId.get(id) ?? await reprobeRow(id, select));
    }
  }
  return locked;
}

async function reprobeRow<Row>(id: string, select: SelectLockedRows<Row>): Promise<Row> {
  try {
    const [row] = await select(eq(orderLines.id, id), { noWait: true });
    if (row === undefined) throw new NotFoundError('订单行', id);
    return row;
  } catch (error) {
    if (postgresErrorCode(error) === '55P03') throw new OrderLineLockBusy(id);
    throw error;
  }
}
