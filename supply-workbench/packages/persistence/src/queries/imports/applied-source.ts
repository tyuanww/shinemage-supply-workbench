import { and, eq, sql, type SQLWrapper } from 'drizzle-orm';
import { importBatches, importRows } from '../../schema/archive.js';

export function isAppliedImportBatch() {
  return and(eq(importBatches.status, 'committed'), isNotProcurementReplay(importBatches));
}

export function isPublishedImportBatch() {
  return and(isAppliedImportBatch(), sql`case ${importBatches.template}
    when 'po-master-v1' then exists (
      select 1 from ${importRows} where ${importRows.importBatchId} = ${importBatches.id}
        and ${importRows.targetId} is not null and ${importRows.action} not in ('skip', 'conflict')
    )
    when 'batch-confirmed-arrival-v1' then exists (
      select 1 from ${importRows} where ${importRows.importBatchId} = ${importBatches.id} and ${importRows.action} = 'update'
    )
    when 'factory-progress-v1' then ${importBatches.supersededAt} is null
    else true
  end`);
}

export function isNotProcurementReplay({ template, fileMeta }: {
  readonly template: SQLWrapper;
  readonly fileMeta: SQLWrapper;
}) {
  return sql`(${template} <> 'po-master-v1' or not (${fileMeta} ? 'procurementReplayOf'))`;
}
