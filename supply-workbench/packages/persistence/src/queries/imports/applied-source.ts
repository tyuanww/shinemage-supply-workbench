import { and, eq, sql, type SQLWrapper } from 'drizzle-orm';
import { importBatches, importRows } from '../../schema/archive.js';
import { procurementImportFiles } from '../../schema/procurement.js';

export function isAppliedImportBatch() {
  return and(eq(importBatches.status, 'committed'), isOriginalImportBatch(importBatches));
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

export function isOriginalImportBatch({ id, fileId, template }: { readonly id: SQLWrapper; readonly fileId: SQLWrapper; readonly template: SQLWrapper }) {
  return sql`(${template} <> 'po-master-v1' or not exists (
    select 1 from ${procurementImportFiles}
    where ${procurementImportFiles.fileId} = ${fileId} and ${procurementImportFiles.importBatchId} <> ${id}
  ))`;
}
