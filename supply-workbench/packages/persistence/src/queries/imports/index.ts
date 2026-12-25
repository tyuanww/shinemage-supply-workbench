import { bomBaseline, storedBomBaseline } from '../../../../application/src/imports/bom-baseline.js';
import type { BomPreviewGroup } from '../../../../application/src/ports/bom-preview.js';
import { NotFoundError } from '@sw/application/errors';
import type { ImportListQuery } from '../../../../application/src/imports/views.js';
import type { ImportQueries } from '../../../../application/src/ports/import-queries.js';
import type { ProcurementPreview } from '../../../../application/src/ports/procurement-preview.js';
import type { AppDatabase } from '../../client.js';
import { importBatches, importRows } from '../../schema/archive.js';
import { itemCodes, parties, partyAliases, storedFiles, users } from '../../schema/platform.js';
import { and, asc, count, countDistinct, desc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import { pendingProcurementAliasCount, procurementSubmission } from './procurement.js';
import { factoryReceipt } from './factory-receipt.js';
import { toListItem, toSummary } from './summary.js';
import { readRowSummary } from './summary-rows.js';
import { rowFilter, rowView } from './rows.js';
import { bomLineRepository } from '../../repositories/products.js';

const DEFAULT_PAGE = 1;
const DEFAULT_PAGE_SIZE = 50;
type ReadDatabase = Pick<AppDatabase, 'select' | 'selectDistinctOn'>;
const snapshot = { isolationLevel: 'repeatable read', accessMode: 'read only' } as const;
type BatchReferenceKeys = Pick<typeof importBatches.$inferSelect, 'createdBy' | 'factoryPartyId' | 'fileId'>;
const { fileMeta, ...batchFields } = getTableColumns(importBatches);
const historyColumns = {
  id: importBatches.id,
  template: importBatches.template,
  factoryPartyId: importBatches.factoryPartyId,
  status: importBatches.status,
  coverage: importBatches.coverage,
  fileId: importBatches.fileId,
  fileMeta: sql`jsonb_build_object('bytes', ${fileMeta} -> 'bytes', 'pendingLinks', ${fileMeta} -> 'pendingLinks')`,
  createdBy: importBatches.createdBy,
  createdAt: importBatches.createdAt,
  committedAt: importBatches.committedAt,
  sourceKey: importBatches.sourceKey,
};

export function importQueries(db: AppDatabase): ImportQueries {
  return {
    getBatch: async (input) => {
      const { batch, summary } = await db.transaction((read) => batchSummary(read, input.importBatchId), snapshot);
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
    listBatches: (query) => listBatches(db, query),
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

async function listBatches(db: AppDatabase, query: ImportListQuery) {
  const page = query.page ?? DEFAULT_PAGE;
  const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
  const where = batchFilter(query);
  return db.transaction(async (read) => {
    const rows = await read.select(historyColumns).from(importBatches).where(where)
      .orderBy(desc(importBatches.createdAt), desc(importBatches.id))
      .limit(pageSize).offset((page - 1) * pageSize);
    const names = await lookup(read, { batches: rows });
    const items = rows.map((batch) => toListItem({ batch, names }));
    return { items, page: { page, pageSize, total: await totalOf(read, where) } };
  }, snapshot);
}

async function batchSummary(db: ReadDatabase, id: string) {
  const batch = await oneBatch(db, id);
  const rows = await readRowSummary(db, batch.id);
  const names = await lookup(db, { batches: [batch], committedBy: batch.committedBy });
  const pendingAliases = await pendingAliasCount(db, rows.supplierNormNames);
  const pendingCodes = await pendingCodeCount(db, rows.codeNorms);
  const summary = toSummary({ batch, rows, names, pendingAliases, pendingCodes, hasProcurementPreview: batch.hasProcurementPreview });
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
    ...batchFields,
    fileMeta: sql`case when jsonb_typeof(${fileMeta}) = 'object'
      then ${fileMeta} - array['procurement', 'procurementComparison', 'bomPreview', 'fingerprints', 'images', 'codeLinks']::text[]
      else ${fileMeta} end`,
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

async function lookup(db: ReadDatabase, { batches, committedBy }: {
  readonly batches: readonly BatchReferenceKeys[];
  readonly committedBy?: string | null;
}) {
  const userIds = referenceKeys([...batches.map((batch) => batch.createdBy), committedBy]);
  const partyIds = referenceKeys(batches.map((batch) => batch.factoryPartyId));
  const fileHashes = referenceKeys(batches.map((batch) => batch.fileId));
  return {
    userRows: userIds.length === 0 ? [] : await db.select({ id: users.id, name: users.name })
      .from(users).where(inArray(users.id, userIds)),
    partyRows: partyIds.length === 0 ? [] : await db.select({ id: parties.id, displayName: parties.displayName })
      .from(parties).where(inArray(parties.id, partyIds)),
    fileRows: fileHashes.length === 0 ? [] : await db.selectDistinctOn([storedFiles.sha256], {
      sha256: storedFiles.sha256, originalName: storedFiles.originalName, size: storedFiles.size,
    }).from(storedFiles).where(inArray(storedFiles.sha256, fileHashes))
      .orderBy(storedFiles.sha256, asc(storedFiles.createdAt), asc(storedFiles.id)),
  };
}

function referenceKeys(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((value) => value !== null && value !== undefined))];
}

async function pendingCodeCount(db: ReadDatabase, codes: readonly string[]): Promise<number> {
  if (codes.length === 0) return 0;
  const [known] = await db.select({ value: countDistinct(itemCodes.codeNorm) }).from(itemCodes)
    .where(sql`${itemCodes.codeNorm} = any(array(select jsonb_array_elements_text(${JSON.stringify(codes)}::jsonb)))`);
  if (known === undefined) throw new Error('已识别编码计数没有结果');
  return codes.length - known.value;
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

function batchFilter(query: ImportListQuery) {
  const parts = [
    query.template === undefined ? undefined : eq(importBatches.template, query.template),
    query.status === undefined ? undefined : eq(importBatches.status, query.status),
    query.factoryPartyId === undefined ? undefined : eq(importBatches.factoryPartyId, query.factoryPartyId),
  ].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : and(...parts);
}

async function totalOf(db: ReadDatabase, where: ReturnType<typeof batchFilter>): Promise<number> {
  const [row] = await db.select({ total: count() }).from(importBatches).where(where);
  if (row === undefined) throw new Error('导入批次计数没有结果');
  return row.total;
}
