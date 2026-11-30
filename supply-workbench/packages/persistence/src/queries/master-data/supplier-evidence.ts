import { and, eq, isNotNull, ne, sql, type SQL } from 'drizzle-orm';
import { isNotProvided, normalizeText } from '@sw/domain';
import type { AppDatabase } from '../../client.js';
import { importBatches, importRows } from '../../schema/archive.js';
import { partyAliases } from '../../schema/platform.js';
import { procurementObservations } from '../../schema/procurement.js';

type ReadDatabase = Pick<AppDatabase, 'select'>;

export async function supplierAliasBatchFilter(db: ReadDatabase, batchId: string): Promise<SQL | null> {
  const names = await batchSupplierNames(db, batchId);
  if (names === null) return null;
  return sql`(${partyAliases.firstSeenImportBatchId} = ${batchId}
    or ${partyAliases.normName} in (select jsonb_array_elements_text(${JSON.stringify(names)}::jsonb)))`;
}

async function batchSupplierNames(db: ReadDatabase, batchId: string): Promise<readonly string[] | null> {
  const [batch] = await db.select({ id: importBatches.id }).from(importBatches)
    .where(and(eq(importBatches.id, batchId), eq(importBatches.template, 'po-master-v1'), eq(importBatches.status, 'committed')));
  if (batch === undefined) return null;

  const finished = db.select({ name: textOf(sql`${importRows.parsed}->'supplierRaw'->'value'`) }).from(importRows)
    .where(and(eq(importRows.importBatchId, batchId), isNotNull(importRows.targetId), ne(importRows.action, 'skip')));
  const components = db.select({ name: textOf(sql`${procurementObservations.fact}->'supplierRaw'`) }).from(procurementObservations)
    .where(and(eq(procurementObservations.importBatchId, batchId), isNotNull(procurementObservations.materialLineId)));

  const names = new Set<string>();
  for (const { name } of await finished.union(components)) {
    if (name !== null && !isNotProvided(name)) names.add(normalizeText(name));
  }
  return [...names];
}

function textOf(value: SQL): SQL<string | null> {
  return sql`case when jsonb_typeof(${value}) = 'string' then ${value} #>> '{}' end`;
}
