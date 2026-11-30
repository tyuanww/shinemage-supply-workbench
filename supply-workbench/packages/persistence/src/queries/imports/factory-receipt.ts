import { count, eq, sql } from 'drizzle-orm';
import { unionAll } from 'drizzle-orm/pg-core';
import type { FactoryReportKind } from '@sw/domain';
import type { AppDatabase } from '../../client.js';
import { factoryReportTables } from '../factory-links/report-tables.js';
import { isActiveFactoryBatch } from '../factory-links/snapshot-scope.js';
import { actionableFactoryReport } from '../factory-report-actionable.js';

export async function factoryReceipt(db: Pick<AppDatabase, 'select'>, batchId: string) {
  const isActive = await isActiveFactoryBatch(db, batchId);
  const report = (kind: FactoryReportKind) => {
    const table = factoryReportTables[kind];
    const pending = isActive ? actionableFactoryReport(kind, table.linkStatus) : sql`false`;
    return db.select({ pending: pending.as('pending') }).from(table).where(eq(table.importBatchId, batchId));
  };
  const reports = unionAll(
    report('in_transit'), report('shipment'), report('stock'), report('schedule'),
    report('demand'), report('packaging_combo'), report('customer_supplied'),
  ).as('factory_receipt_reports');
  const [receipt] = await db.select({
    publishedRows: count(),
    pendingRows: sql<number>`count(*) filter (where ${reports.pending})`.mapWith(Number),
  }).from(reports);
  if (receipt === undefined) throw new Error('工厂回执计数没有结果');
  return receipt;
}
