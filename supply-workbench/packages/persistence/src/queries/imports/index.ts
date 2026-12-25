import { bomBaseline, storedBomBaseline } from '../../../../application/src/imports/bom-baseline.js';
import type { BomPreviewGroup } from '../../../../application/src/ports/bom-preview.js';
import { NotFoundError } from '@sw/application/errors';
import type { ImportQueries } from '../../../../application/src/ports/import-queries.js';
import type { ProcurementPreview } from '../../../../application/src/ports/procurement-preview.js';
import type { AppDatabase } from '../../client.js';
import { importBatches, importRows } from '../../schema/archive.js';
import { itemCodes, parties, partyAliases, storedFiles, users } from '../../schema/platform.js';
import { and, asc, count, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { pendingProcurementAliasCount, procurementSubmission } from './procurement.js';
import { factoryReceipt } from './factory-receipt.js';
import { supplierNormNames, toSummary } from './summary.js';
import { rowFilter, rowView } from './rows.js';
import { bomLineRepository } from '../../repositories/products.js';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 50;
type ReadDatabase = Pick<AppDatabase, 'select'>;
const { fileMeta, ...batchFields } = getTableColumns(importBatches);
const batchColumns = {
  ...batchFields,
  fileMeta: sql`case when jsonb_typeof(${fileMeta}) = 'object' then ${fileMeta} - 'procurement' - 'procurementComparison' - 'bomPreview' else ${fileMeta} end`,
};

export function importQueries(db: AppDatabase): ImportQueries {
  return {
    getBatch: async (input) => {
      const { batch, summary } = await db.transaction((read) => batchSummary(read, input.importBatchId), {
        isolationLevel: 'repeatable read', accessMode: 'read only',
      });
      if (batch.bomGroups === null) return summary;
      const isStale = batch.status === 'parsed' && await hasChangedBom(db, { groups: batch.bomGroups, expected: storedBomBaseline(batch.fileMeta) });
      return { ...summary, bomPreview: { groups: batch.bomGroups, stale: isStale } };
    },
    async getProcurementPreview(importBatchId) {
      const row = (await db.select({ procurement: sql<ProcurementPreview | null>`case when ${importBatches.template} = 'po-master-v1' then ${fileMeta} -> 'procurement' end` })
        .from(importBatches).where(eq(importBatches.id, importBatchId)))[0];
      if (row === undefined) throw new NotFoundError('导入批次', importBatchId);
      return row.procurement;
    },
    getProcurementSubmission: (id) => procurementSubmission(db, id),
    async listBatches(query) {
      const page = query.page ?? DEFAULT_PAGE;
      const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
      const where = batchFilter(query);
      const rows = await db.select(batchColumns).from(importBatches).where(where).orderBy(desc(importBatches.createdAt)).limit(pageSize).offset((page - 1) * pageSize);
      const names = await lookup(db);
      return { items: rows.map((row) => toSummary({ batch: row, rows: [], names, pendingAliases: 0 })).map(listItem), page: { page, pageSize, total: await totalOf(db, where) } };
    },
    async listRows(query) {
      const page = query.page ?? DEFAULT_PAGE;
      const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
      const where = rowFilter(query);
      const [rows, [total]] = await Promise.all([
        db.select().from(importRows).where(where).orderBy(asc(importRows.rowNo), asc(importRows.id))
          .limit(pageSize).offset((page - 1) * pageSize),
        db.select({ value: count() }).from(importRows).where(where),
      ]);
      if (total === undefined) throw new Error('导入明细计数没有结果');
      return { items: rows.map(rowView), page: { page, pageSize, total: total.value } };
    },
  };
}

async function batchSummary(db: ReadDatabase, id: string) {
  const batch = await oneBatch(db, id);
  const rows = await db.select().from(importRows).where(eq(importRows.importBatchId, batch.id));
  const names = await lookup(db);
  const pendingAliases = await pendingAliasCount(db, supplierNormNames(rows));
  const summary = toSummary({ batch, rows, names, pendingAliases, hasProcurementPreview: batch.hasProcurementPreview });
  if (summary.status === 'committed' && summary.template === 'factory-progress-v1') {
    return { batch, summary: { ...summary, factoryReceipt: await factoryReceipt(db, id) } };
  }
  if (summary.status === 'committed' && summary.template === 'po-master-v1' && summary.procurementReplayOf === undefined) {
    return { batch, summary: { ...summary, pendingProcurementAliases: await pendingProcurementAliasCount(db, id) } };
  }
  return { batch, summary };
}

async function oneBatch(db: ReadDatabase, id: string) {
  const row = (await db.select({
    ...batchColumns,
    bomGroups: sql<readonly BomPreviewGroup[] | null>`case when ${importBatches.template} = 'bom-v1' then ${fileMeta} -> 'bomPreview' end`,
    hasProcurementPreview: sql<boolean>`coalesce(${importBatches.template} = 'po-master-v1' and jsonb_typeof(${fileMeta} -> 'procurement') = 'object', false)`,
  }).from(importBatches).where(eq(importBatches.id, id)))[0];
  if (row === undefined) throw new NotFoundError('导入批次', id);
  return row;
}

async function hasChangedBom(db: AppDatabase, { groups, expected }: { readonly groups: readonly BomPreviewGroup[]; readonly expected: string | undefined }): Promise<boolean> {
  const current = await bomLineRepository(db).listCurrentParts(groups.map(({ barcode }) => barcode));
  return await bomBaseline(current) !== expected;
}

async function lookup(db: ReadDatabase) {
  return {
    userRows: await db.select().from(users),
    partyRows: await db.select().from(parties),
    fileRows: await db.select().from(storedFiles),
    codeRows: await db.select().from(itemCodes),
  };
}

async function pendingAliasCount(db: ReadDatabase, names: readonly string[]): Promise<number> {
  if (names.length === 0) return 0;
  const [approved] = await db.select({ value: count() }).from(partyAliases).where(and(
    eq(partyAliases.status, 'approved'),
    sql`${partyAliases.normName} in (select jsonb_array_elements_text(${JSON.stringify(names)}::jsonb))`,
  ));
  if (approved === undefined) throw new Error('已通过供应商别名计数没有结果');
  return names.length - approved.value;
}

function batchFilter(query: { readonly template?: string; readonly status?: string; readonly factoryPartyId?: string }) {
  const parts = [
    query.template === undefined ? undefined : eq(importBatches.template, query.template),
    query.status === undefined ? undefined : eq(importBatches.status, query.status),
    query.factoryPartyId === undefined ? undefined : eq(importBatches.factoryPartyId, query.factoryPartyId),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : and(...parts);
}

async function totalOf(db: AppDatabase, where: ReturnType<typeof batchFilter>): Promise<number> {
  const [row] = await db.select({ total: count() }).from(importBatches).where(where);
  if (row === undefined) throw new Error('导入批次计数没有结果');
  return row.total;
}

function listItem(summary: Awaited<ReturnType<typeof toSummary>>) {
  return {
    id: summary.id,
    template: summary.template,
    factoryParty: summary.factoryParty,
    status: summary.status,
    ...(summary.coverage === undefined ? {} : { coverage: summary.coverage }),
    originalName: summary.file.originalName,
    createdBy: summary.createdBy,
    createdAt: summary.createdAt,
    committedAt: summary.committedAt,
    ...(summary.source === undefined ? {} : { sourceKey: summary.source.key }),
  };
}
