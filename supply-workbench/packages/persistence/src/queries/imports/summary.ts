import { factoryReportDayOf, factoryRevisionOf, importCoverageOf, TEMPLATE_IDS, IMPORT_STATUSES } from '@sw/domain';
import type { ImportBatchListItem, ImportBatchSummary, ImportDecisions } from '../../../../application/src/imports/views.js';
import { instant, instantOrNull } from '../../mappers/time.js';
import type { importBatches } from '../../schema/archive.js';
import type { parties, storedFiles, users } from '../../schema/platform.js';
import type { RowSummary } from './summary-rows.js';

type Lookup = {
  readonly userRows: readonly Pick<typeof users.$inferSelect, 'id' | 'name'>[];
  readonly partyRows: readonly Pick<typeof parties.$inferSelect, 'id' | 'displayName'>[];
  readonly fileRows: readonly Pick<typeof storedFiles.$inferSelect, 'sha256' | 'originalName' | 'size'>[];
};

type Batch = typeof importBatches.$inferSelect;
type BatchHeader = Pick<Batch, 'id' | 'template' | 'factoryPartyId' | 'status' | 'coverage'>;
type BatchListFields = BatchHeader & Pick<Batch, 'fileId' | 'fileMeta' | 'createdBy' | 'createdAt' | 'committedAt' | 'sourceKey'>;

type SummaryInput = {
  readonly batch: Batch;
  readonly names: Lookup;
  readonly rows: RowSummary;
  readonly pendingAliases: number;
  readonly pendingCodes: number;
  readonly hasProcurementPreview?: boolean;
};

export function toSummary({ batch, rows, names, pendingAliases, pendingCodes, hasProcurementPreview }: SummaryInput): ImportBatchSummary {
  const candidateKeyVersion = candidateKeyVersionOf(batch.fileMeta);
  const procurementReplayOf = textOf(batch.fileMeta, 'procurementReplayOf');
  const source = sourceOf(batch);
  return {
    ...batchHeader(batch, names),
    ...(source === undefined ? {} : { source }),
    ...(candidateKeyVersion === null ? {} : { candidateKeyVersion }),
    revision: batch.revision === undefined ? 0 : batch.revision,
    file: fileOf(batch, names.fileRows),
    fileMeta: metaOf(batch.fileMeta),
    ...(hasProcurementPreview === true ? { hasProcurementPreview } : {}),
    ...(procurementReplayOf === null ? {} : { procurementReplayOf }),
    stats: {
      rows: rows.rows,
      byAction: rows.byAction,
      byIssue: rows.byIssue,
      pendingAliases,
      pendingCodes,
      pendingLinks: pendingLinks(batch.template, batch.fileMeta),
    },
    issueGroups: rows.issueGroups,
    ignoredSheets: stringsOf(batch.fileMeta, 'ignoredSheets'),
    decisions: decisionsOf(batch.decisions),
    unresolvedConflicts: rows.byAction.conflict,
    createdBy: userOf(names.userRows, batch.createdBy),
    createdAt: instant(batch.createdAt),
    committedBy: batch.committedBy === null ? null : userOf(names.userRows, batch.committedBy),
    committedAt: instantOrNull(batch.committedAt),
    error: batch.error,
  };
}

export function toListItem({ batch, names }: { readonly batch: BatchListFields; readonly names: Lookup }): ImportBatchListItem {
  const header = batchHeader(batch, names);
  const file = fileOf(batch, names.fileRows);
  pendingLinks(batch.template, batch.fileMeta);
  return {
    ...header,
    originalName: file.originalName,
    createdBy: userOf(names.userRows, batch.createdBy),
    createdAt: instant(batch.createdAt),
    committedAt: instantOrNull(batch.committedAt),
    ...(batch.sourceKey === null ? {} : { sourceKey: batch.sourceKey }),
  };
}

function batchHeader(batch: BatchHeader, names: Lookup) {
  return {
    id: batch.id,
    template: oneOf({ values: TEMPLATE_IDS, value: batch.template, label: '模板' }),
    factoryParty: partyOf(names.partyRows, batch.factoryPartyId),
    status: oneOf({ values: IMPORT_STATUSES, value: batch.status, label: '导入状态' }),
    coverage: importCoverageOf(batch.coverage),
  };
}

function sourceOf(batch: Batch): ImportBatchSummary['source'] {
  if (batch.sourceKey === null) return undefined;
  const reportDay = factoryReportDayOf(batch.fileMeta);
  const meta = isRecord(batch.fileMeta) ? batch.fileMeta : {};
  const isHistoryOnly = meta.factoryHistoryOnly === true;
  const isArchivePreview = batch.status === 'parsed' && meta.factoryArchivePreview === true;
  const replayOf = textOf(batch.fileMeta, 'factoryReplayOf');
  const revisionApproval = factoryRevisionOf(meta);
  return { key: batch.sourceKey, fingerprint: batch.sourceFingerprint, effectiveAt: instantOrNull(batch.effectiveAt),
    supersededAt: instantOrNull(batch.supersededAt), ...(reportDay === null ? {} : { reportDay }),
    ...(isHistoryOnly ? { historyOnly: true } : {}), ...(isArchivePreview ? { isArchivePreview: true } : {}),
    ...(replayOf === null ? {} : { replayOf }), ...(revisionApproval === null ? {} : { revisionApproval }) };
}

function fileOf(batch: Pick<Batch, 'id' | 'fileId' | 'fileMeta'>, files: Lookup['fileRows']) {
  const stored = files.find((file) => file.sha256 === batch.fileId);
  const size = stored?.size ?? bytesOf(batch.fileMeta);
  if (size === undefined) throw new Error(`导入批次 ${batch.id} 没有文件大小`);
  return { originalName: stored?.originalName ?? batch.fileId, size, sha256: batch.fileId };
}

function metaOf(value: unknown) {
  return { sheets: sheetsOf(value), coreXmlModifiedAt: textOf(value, 'coreXmlModifiedAt') };
}

function candidateKeyVersionOf(value: unknown): string | null {
  return textOf(value, 'candidateKeyVersion');
}

function sheetsOf(value: unknown): { readonly name: string; readonly hidden: boolean }[] {
  if (!isRecord(value) || !Array.isArray(value.sheets)) return [];
  return value.sheets.flatMap(sheetOf);
}

function sheetOf(value: unknown): { readonly name: string; readonly hidden: boolean }[] {
  if (!isRecord(value) || typeof value.name !== 'string' || typeof value.hidden !== 'boolean') return [];
  return [{ name: value.name, hidden: value.hidden }];
}

function pendingLinks(template: string, value: unknown): number {
  if (isRecord(value) && typeof value.pendingLinks === 'number') return value.pendingLinks;
  if (template !== 'factory-progress-v1') return 0;
  throw new Error('代工厂批次没有待审核对照计数');
}

function decisionsOf(value: unknown): ImportDecisions {
  if (!isRecord(value)) return { issueDecisions: {}, rowSkips: [], conflictResolutions: [] };
  return { issueDecisions: dateDecision(value.issueDecisions), rowSkips: skipsOf(value.rowSkips), conflictResolutions: resolutionsOf(value.conflictResolutions) };
}

function dateDecision(value: unknown): ImportDecisions['issueDecisions'] {
  if (!isRecord(value)) return {};
  if (value.DATE_NO_YEAR === 'fill_file_year' || value.DATE_NO_YEAR === 'keep_null') return { DATE_NO_YEAR: value.DATE_NO_YEAR };
  return {};
}

function skipsOf(value: unknown): ImportDecisions['rowSkips'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => (isRecord(item) && typeof item.rowId === 'string' && typeof item.reason === 'string' ? [{ rowId: item.rowId, reason: item.reason }] : []));
}

function resolutionsOf(value: unknown): ImportDecisions['conflictResolutions'] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!isRecord(item) || typeof item.rowId !== 'string') return [];
    const target = item.targetOrderLineId;
    if (target !== null && typeof target !== 'string') return [];
    return [{ rowId: item.rowId, targetOrderLineId: target }];
  });
}

function partyOf(rows: Lookup['partyRows'], id: string | null) {
  if (id === null) return null;
  const party = rows.find((item) => item.id === id);
  if (party === undefined) return { id, displayName: null, rawName: null };
  return { id: party.id, displayName: party.displayName, rawName: null };
}

function userOf(rows: Lookup['userRows'], id: string) {
  const user = rows.find((item) => item.id === id);
  return { id, name: user?.name ?? id };
}

function bytesOf(value: unknown): number | undefined {
  if (!isRecord(value) || typeof value.bytes !== 'number') return undefined;
  return value.bytes;
}

function stringsOf(value: unknown, key: string): string[] {
  if (!isRecord(value) || !Array.isArray(value[key])) return [];
  return value[key].filter((item) => typeof item === 'string');
}

function textOf(value: unknown, key: string): string | null {
  if (!isRecord(value) || typeof value[key] !== 'string') return null;
  return value[key];
}

function oneOf<T extends string>({ values, value, label }: { readonly values: readonly T[]; readonly value: string; readonly label: string }): T {
  for (const item of values) if (item === value) return item;
  throw new Error(`认不出的${label}: ${value}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
