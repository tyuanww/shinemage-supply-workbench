import { and, eq, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { isNotProvided, normalizeText } from '@sw/domain';
import type { AppDatabase } from '../../client.js';
import { importBatches, importRows } from '../../schema/archive.js';
import { procurementObservations } from '../../schema/procurement.js';

export async function batchSupplierNames(db: AppDatabase, batchId: string): Promise<readonly string[] | null> {
  const [batch] = await db.select({ id: importBatches.id }).from(importBatches)
    .where(and(eq(importBatches.id, batchId), eq(importBatches.template, 'po-master-v1'), eq(importBatches.status, 'committed')));
  if (batch === undefined) return null;

  // 成品提交会写入目标订单行，子件提交只统计已关联物料订单行的观察。
  const [finished, components] = await Promise.all([
    db.selectDistinct({ name: textOf(sql`${importRows.parsed}->'supplierRaw'->'value'`) }).from(importRows)
      .where(and(eq(importRows.importBatchId, batchId), isNotNull(importRows.targetId), ne(importRows.action, 'skip'))),
    db.selectDistinct({ name: textOf(sql`${procurementObservations.fact}->'supplierRaw'`) }).from(procurementObservations)
      .where(and(eq(procurementObservations.importBatchId, batchId), isNotNull(procurementObservations.materialLineId))),
  ]);

  const names = new Set<string>();
  for (const { name } of [...finished, ...components]) {
    if (name !== null && !isNotProvided(name)) names.add(normalizeText(name));
  }
  return [...names];
}

function textOf(value: SQL): SQL<string | null> {
  return sql`case when jsonb_typeof(${value}) = 'string' then ${value} #>> '{}' end`;
}
