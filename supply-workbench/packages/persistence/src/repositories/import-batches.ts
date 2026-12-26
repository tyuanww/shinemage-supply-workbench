import { and, asc, desc, eq, isNotNull, isNull, ne, notInArray, or, sql } from 'drizzle-orm';
import { NotFoundError } from '@sw/application/errors';
import type { ImportBatch, ImportRow, LocalDate } from '@sw/domain';
import { IMPORT_ACTIONS, IMPORT_STATUSES, TEMPLATE_IDS, factoryReportDayOf, factoryRevisionOf, importCoverageOf, projectLatestImportPresence } from '@sw/domain';
import type { ImportBatchRepository, ImportRowDecision, PoMasterPresenceRow } from '../../../application/src/ports/import-batch-repository.js';
import type { AppDatabase } from '../client.js';
import { importBatches, importRows } from '../schema/archive.js';
import { orderLines, orderLineSnapshots } from '../schema/orders.js';
import { entityId, entityIdOrNull } from '../mappers/id.js';
import { importIssueFrom } from '../mappers/issues.js';
import { instant, instantOrNull } from '../mappers/time.js';
import { isAppliedImportBatch } from '../queries/imports/applied-source.js';
import { importWriteChunks } from './import-write-chunks.js';

export function importBatchRepository(db: AppDatabase): ImportBatchRepository {
  return {
    async get(id) {
      const found = await findBatch(db, id);
      if (found === undefined) throw new NotFoundError('导入批次', id);
      return found;
    },
    find: (id) => findBatch(db, id),
    async save(entity) {
      const revision = entity.revision === undefined ? 0 : entity.revision;
      await db.insert(importBatches).values({ ...entity, coverage: entity.coverage ?? 'full_snapshot', revision }).onConflictDoUpdate({ target: importBatches.id, set: { ...entity, coverage: entity.coverage ?? 'full_snapshot', revision } });
    },
    async saveConditional(entity, expectedRevision) {
      const result = await db.update(importBatches).set({ ...entity, coverage: entity.coverage ?? 'full_snapshot', revision: expectedRevision + 1 }).where(and(eq(importBatches.id, entity.id), eq(importBatches.revision, expectedRevision)));
      return (result.rowCount === undefined || result.rowCount === null ? 0 : result.rowCount) > 0;
    },
    lockRevision: (id, revision) => lockRevision(db, { id, revision }),
    async list(status) {
      const filter = status === undefined ? undefined : eq(importBatches.status, status);
      return (await db.select().from(importBatches).where(filter)).map(toBatch);
    },
    listCurrentPoMasterRows: (keys) => currentPoMasterRows(db, keys),
    async listAppliedPoMasterBatches() {
      return (await db.select().from(importBatches).where(and(eq(importBatches.template, 'po-master-v1'), isAppliedImportBatch()))).map(toBatch);
    },
    listPoMasterPresence: () => poMasterPresence(db),
    findFactorySnapshotReplay: (batch) => findFactorySnapshotReplay(db, batch),
    findFactoryPeriodHead: (batch, day) => findFactoryPeriodHead(db, { batch, day }),
    listFactorySnapshotPredecessors: (batch) => factorySnapshotPredecessors(db, batch),
    async listRows(batchId) {
      const rows = await db.select().from(importRows).where(eq(importRows.importBatchId, batchId))
        .orderBy(asc(importRows.rowNo), asc(importRows.id));
      return rows.map(toRow);
    },
    applyRowDecisions: (batchId, decisions) => applyRowDecisions(db, { batchId, decisions }),
    saveRow: (row) => saveImportRows(db, [row]),
    saveRows: (rows) => saveImportRows(db, rows),
  };
}

async function lockRevision(db: AppDatabase, { id, revision }: { readonly id: string; readonly revision: number }): Promise<boolean> {
  const [row] = await db.select({ id: importBatches.id }).from(importBatches)
    .where(and(eq(importBatches.id, id), eq(importBatches.revision, revision))).for('no key update');
  return row !== undefined;
}

async function applyRowDecisions(db: AppDatabase, { batchId, decisions }: {
  readonly batchId: string;
  readonly decisions: readonly ImportRowDecision[];
}): Promise<void> {
  await db.execute(sql`
    update ${importRows} as row
    set action = decision.action,
      skip_reason = decision."skipReason",
      target_id = case when decision.action = 'skip' then row.target_id else decision."targetId" end
    from jsonb_to_recordset(${JSON.stringify(decisions)}::jsonb)
      as decision("rowId" text, action text, "skipReason" text, "targetId" text)
    where row.id = decision."rowId" and row.import_batch_id = ${batchId}
      and (row.action is distinct from decision.action
        or row.skip_reason is distinct from decision."skipReason"
        or (decision.action <> 'skip' and row.target_id is distinct from decision."targetId"))
  `);
}

async function saveImportRows(db: AppDatabase, rows: readonly ImportRow[]): Promise<void> {
  for (const chunk of importWriteChunks(rows)) {
    await db.insert(importRows).values(chunk).onConflictDoUpdate({
      target: importRows.id,
      set: {
        importBatchId: sql`excluded.import_batch_id`,
        sheetName: sql`excluded.sheet_name`,
        rowNo: sql`excluded.row_no`,
        raw: sql`excluded.raw`,
        parsed: sql`excluded.parsed`,
        issues: sql`excluded.issues`,
        action: sql`excluded.action`,
        targetId: sql`excluded.target_id`,
        skipReason: sql`excluded.skip_reason`,
      },
    });
  }
}

async function poMasterPresence(db: AppDatabase): Promise<readonly PoMasterPresenceRow[]> {
  const latest = db.selectDistinctOn([importRows.targetId], {
    targetId: importRows.targetId, batchId: importBatches.id, factoryPartyId: importBatches.factoryPartyId,
  }).from(importRows)
    .innerJoin(importBatches, eq(importBatches.id, importRows.importBatchId))
    .innerJoin(orderLines, eq(orderLines.id, importRows.targetId))
    .where(and(eq(orderLines.origin, 'import_po_master'), eq(importBatches.template, 'po-master-v1'),
      isAppliedImportBatch(), notInArray(importRows.action, ['skip', 'conflict'])))
    .orderBy(asc(importRows.targetId), desc(sql`coalesce(${importBatches.committedAt}, ${importBatches.updatedAt})`), desc(importBatches.id))
    .as('latest_po_source');
  const rows = await db.select({
    id: orderLines.id, origin: orderLines.origin,
    latestImportPresence: orderLines.latestImportPresence, missingInLatestImport: orderLines.missingInLatestImport,
    batchId: latest.batchId, factoryPartyId: latest.factoryPartyId,
  }).from(orderLines).leftJoin(latest, eq(latest.targetId, orderLines.id))
    .where(eq(orderLines.origin, 'import_po_master')).orderBy(asc(orderLines.id));
  return rows.map((row) => ({
    id: row.id, ...projectLatestImportPresence(row),
    source: row.batchId === null ? null : { factoryPartyId: row.factoryPartyId },
  }));
}

async function findFactorySnapshotReplay(db: AppDatabase, batch: ImportBatch): Promise<ImportBatch | undefined> {
  if (batch.sourceKey == null) return undefined;
  const replaced = factoryRevisionOf(batch.fileMeta)?.replacesBatchId;
  const [row] = await db.select().from(importBatches)
    .where(and(ne(importBatches.id, batch.id), eq(importBatches.template, 'factory-progress-v1'),
      eq(importBatches.status, 'committed'), eq(importBatches.sourceKey, batch.sourceKey),
      sql`${importBatches.fileMeta}->>'factoryReportDay' is not distinct from ${factoryReportDayOf(batch.fileMeta)}::text`,
      replaced === undefined ? undefined : sql`${importBatches.fileMeta}#>>'{factoryRevision,replacesBatchId}' = ${replaced}`,
      sql`coalesce(${importBatches.sourceFingerprint}, ${importBatches.fileId}) = ${batch.sourceFingerprint ?? batch.fileId}`))
    .orderBy(desc(importBatches.committedAt), desc(importBatches.id)).limit(1);
  return row === undefined ? undefined : toBatch(row);
}

async function findFactoryPeriodHead(db: AppDatabase, { batch, day }: { readonly batch: ImportBatch; readonly day: LocalDate }): Promise<ImportBatch | undefined> {
  if (batch.sourceKey == null || batch.factoryPartyId === null) return undefined;
  const [row] = await db.select().from(importBatches).where(and(
    ne(importBatches.id, batch.id), eq(importBatches.template, 'factory-progress-v1'), eq(importBatches.status, 'committed'),
    eq(importBatches.factoryPartyId, batch.factoryPartyId), or(isNull(importBatches.sourceKey),
      and(eq(importBatches.sourceKey, batch.sourceKey), sql`${importBatches.fileMeta}->>'factoryReportDay' = ${day}`,
        sql`not exists (
          select 1 from import_batches successor
          where successor.source_key = ${importBatches.sourceKey} and successor.template = 'factory-progress-v1'
            and successor.status = 'committed' and successor.file_meta->>'factoryReportDay' = ${day}
            and successor.file_meta#>>'{factoryRevision,replacesBatchId}' = ${importBatches.id}
        )`)),
  )).orderBy(desc(sql`(${importBatches.sourceKey} is null)`), desc(importBatches.id)).limit(1);
  return row === undefined ? undefined : toBatch(row);
}

async function factorySnapshotPredecessors(db: AppDatabase, batch: ImportBatch): Promise<readonly ImportBatch[]> {
  const source = batch.sourceKey == null
    ? and(isNull(importBatches.sourceKey), batch.factoryPartyId === null ? isNull(importBatches.factoryPartyId) : eq(importBatches.factoryPartyId, batch.factoryPartyId))
    : and(eq(importBatches.sourceKey, batch.sourceKey), isNull(importBatches.supersededAt));
  const rows = await db.select().from(importBatches)
    .where(and(ne(importBatches.id, batch.id), eq(importBatches.template, 'factory-progress-v1'), eq(importBatches.status, 'committed'), source))
    .orderBy(desc(importBatches.committedAt), desc(importBatches.id));
  return rows.map(toBatch);
}

async function currentPoMasterRows(db: AppDatabase, keys: readonly string[]) {
  if (keys.length === 0) return [];
  const target = sql`${orderLines.candidateKey} in (
    select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb)
  )`;
  const rows = await db.select({ candidateKey: orderLines.candidateKey, parsed: importRows.parsed }).from(orderLines)
    .innerJoin(orderLineSnapshots, eq(orderLineSnapshots.id, orderLines.currentSnapshotId))
    .innerJoin(importRows, and(eq(importRows.id, orderLineSnapshots.importRowId), eq(importRows.targetId, orderLines.id)))
    .innerJoin(importBatches, eq(importBatches.id, importRows.importBatchId))
    .where(and(eq(orderLines.lane, 'finished'), isNotNull(orderLines.candidateKey), notInArray(importRows.action, ['skip', 'conflict']),
      eq(importBatches.template, 'po-master-v1'), isAppliedImportBatch(), target));
  return rows.flatMap(({ candidateKey, parsed }) => candidateKey === null ? [] : [{ candidateKey, parsed }]);
}

async function findBatch(db: AppDatabase, id: string): Promise<ImportBatch | undefined> {
  const row = (await db.select().from(importBatches).where(eq(importBatches.id, id)))[0];
  return row === undefined ? undefined : toBatch(row);
}

function toBatch(row: typeof importBatches.$inferSelect): ImportBatch {
  const { revision, sourceKey, sourceFingerprint, effectiveAt, supersededAt, ...rest } = row;
  return {
    ...rest,
    coverage: importCoverageOf(row.coverage),
    ...(sourceKey === null ? {} : { sourceKey, sourceFingerprint, effectiveAt: instantOrNull(effectiveAt), supersededAt: instantOrNull(supersededAt) }),
    ...(revision === undefined || revision === 0 ? {} : { revision }),
    id: entityId(row.id),
    fileId: entityId(row.fileId),
    factoryPartyId: entityIdOrNull(row.factoryPartyId),
    createdBy: entityId(row.createdBy),
    committedBy: entityIdOrNull(row.committedBy),
    rolledBackBy: entityIdOrNull(row.rolledBackBy),
    template: oneOf({ values: TEMPLATE_IDS, value: row.template, label: '模板' }),
    status: oneOf({ values: IMPORT_STATUSES, value: row.status, label: '导入状态' }),
    createdAt: instant(row.createdAt),
    updatedAt: instant(row.updatedAt),
    committedAt: instantOrNull(row.committedAt),
    rolledBackAt: instantOrNull(row.rolledBackAt),
  };
}

function toRow(row: typeof importRows.$inferSelect): ImportRow {
  return { ...row, id: entityId(row.id), importBatchId: entityId(row.importBatchId), targetId: entityIdOrNull(row.targetId), action: oneOf({ values: IMPORT_ACTIONS, value: row.action, label: '导入动作' }), issues: arrayOf(row.issues) };
}

function arrayOf(value: unknown): ImportRow['issues'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(issueOrEmpty);
}

function issueOrEmpty(value: unknown): ImportRow['issues'] {
  const issue = importIssueFrom(value);
  return issue === null ? [] : [issue];
}

function oneOf<T extends string>({ values, value, label }: { readonly values: readonly T[]; readonly value: string; readonly label: string }): T {
  for (const item of values) if (item === value) return item;
  throw new Error(`认不出的${label}: ${value}`);
}
