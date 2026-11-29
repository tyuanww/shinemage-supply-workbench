import { entityId, normalizeText, type EntityId, type PartyAlias } from '@sw/domain';
import type { ImportTemplate } from '../../ports/import-template.js';
import type { ImportExisting, ParsedImport } from '../../ports/parsed-rows.js';
import type { WorkbookLike } from '../../ports/workbook-reader.js';
import type { ImportRow } from '@sw/domain';

const EMPTY_EXISTING: ImportExisting = { poMaster: [], factoryFingerprints: [], products: [], bomKeys: [] };

export function parseChosen(input: {
  readonly templates: readonly ImportTemplate[];
  readonly templateId: ImportTemplate['id'];
  readonly book: WorkbookLike;
  readonly uploadedAt: string;
  readonly factoryPartyId: string | null;
  readonly factoryNameRaw?: string | null;
  readonly existing?: ImportExisting;
}): ParsedImport {
  const template = input.templates.find((item) => item.id === input.templateId);
  if (template === undefined) throw new Error(`没有模板 ${input.templateId}`);
  const parsed = template.parse(input.book, {
    uploadedAt: input.uploadedAt,
    factoryPartyId: input.factoryPartyId,
    ...(input.factoryNameRaw === undefined ? {} : { factoryNameRaw: input.factoryNameRaw }),
  });
  return template.diff(parsed, input.existing ?? EMPTY_EXISTING);
}

export function importRowsOf({ batchId, parsed, ids }: { readonly batchId: EntityId; readonly parsed: ParsedImport; readonly ids: { next(): EntityId } }): ImportRow[] {
  const toImportRow = (row: ImportDraftRow, parsedPayload: unknown): ImportRow => ({
    id: ids.next(),
    importBatchId: batchId,
    sheetName: row.sheetName,
    rowNo: row.rowNo,
    raw: row.payload,
    parsed: parsedPayload,
    issues: row.issues,
    action: row.action ?? 'create',
    targetId: null,
    skipReason: row.skipReason,
  });
  if (parsed.template === 'batch-confirmed-arrival-v1') {
    return parsed.rows.map((row) => toImportRow(row, row.currentDate === undefined ? row.payload : { ...row.payload, currentDate: row.currentDate }));
  }
  return rowsOf(parsed).map((row) => toImportRow(row, parsedWithIdentity(row)));
}

function parsedWithIdentity(row: ImportDraftRow): unknown {
  const identity = {
    ...(row.fingerprint === undefined ? {} : { fingerprint: row.fingerprint }),
    ...(row.poMasterKey === undefined ? {} : { poMasterKey: row.poMasterKey }),
  };
  if (row.fingerprint === undefined && row.poMasterKey === undefined) return row.payload;
  return isRecord(row.payload) ? { ...row.payload, ...identity } : identity;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function aliasOf({ name, at, batchId = null }: { readonly name: string; readonly at: string; readonly batchId?: EntityId | null | undefined }): PartyAlias {
  const normName = normalizeText(name);
  return {
    id: entityId(`alias:${normName}`),
    createdAt: at,
    updatedAt: at,
    rawName: name,
    normName,
    partyId: null,
    status: 'pending',
    firstSeenImportBatchId: batchId,
    seenCount: 1,
    reviewedBy: null,
    reviewedAt: null,
  };
}

type ImportDraftRow = {
  readonly sheetName: string;
  readonly rowNo: number;
  readonly payload: unknown;
  readonly fingerprint?: string;
  readonly poMasterKey?: string | null;
  readonly issues: ImportRow['issues'];
  readonly action: ImportRow['action'] | null;
  readonly skipReason: string | null;
};

function rowsOf(parsed: ParsedImport): readonly ImportDraftRow[] {
  if (parsed.template === 'factory-progress-v1') {
    return [...parsed.inTransit, ...parsed.shipments, ...parsed.stock, ...parsed.schedule, ...parsed.demand, ...parsed.packagingCombo, ...parsed.customerSupplied];
  }
  return parsed.rows;
}
