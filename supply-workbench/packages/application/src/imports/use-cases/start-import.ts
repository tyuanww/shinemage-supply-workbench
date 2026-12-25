import { factoryReportDayOf, factoryRevisionOf, importCoverageOf, importSourceKey, type EntityId, type FactoryReportRevision, type ImportBatch, type ImportCoverage, type LocalDate, type TemplateId } from '@sw/domain';
import type { StartImport, StartImportDeps } from '../boundary.js';
import type { StartImportInput } from '../views.js';
import type { ImportFingerprint, ImportTemplate } from '../../ports/import-template.js';
import type { ParsedImport } from '../../ports/parsed-rows.js';
import type { StartImportStores } from '../stores.js';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { ImportFactoryRequiredError, ImportTemplateUnknownError, NotFoundError, ValidationFailedError } from '../../shared/errors.js';
import { importRowsOf, parseChosen } from './parse-batch.js';
import { latestPoMaster, previewLookupKeys } from './po-existing.js';
import { procurementComparisonMetadata } from '../po-master-comparison.js';
import { sha256Hex } from '../sha256.js';
import { bomBaseline } from '../bom-baseline.js';
import { previewConfirmedArrivals } from '../confirmed-arrival.js';
import { prepareOwnerMapRows } from '../owner-map-review.js';
import { factorySnapshotBaseline } from './factory-snapshots.js';

export const makeStartImport =
  (deps: StartImportDeps): StartImport =>
  async (input, actor) => {
    authorize(actor, 'imports.write');
    if (input.template === 'batch-confirmed-arrival-v1') authorize(actor, 'records.write');
    if (input.template === 'owner-map-v1') authorize(actor, 'lines.write');
    const template = requireTemplate(deps, input);
    const at = deps.clock.now();
    const bytes = await readBytes(deps, input.fileId);
    const book = await deps.workbooks.read(bytes, nameOf(bytes));
    const preview = await parsedOf({ deps, input, template, book, at });
    const { parsed } = preview;
    const images = await imagesOf({ deps, template, book });
    const facts = template.factsOf(parsed);
    const coverage = await trustedCoverage({ deps, input, parsedCoverage: parsed.coverage ?? 'full_snapshot', bytes, at });
    if (coverage.coverage === 'partial' && template.partialCoverageRejection !== undefined) {
      throw new ValidationFailedError(template.partialCoverageRejection, { field: 'coverage' });
    }
    const procurement = await procurementComparisonMetadata(parsed);
    const started = { ...preview, procurement, fingerprints: template.identityOf(parsed), failure: bomIdentityFailure(parsed) ?? structuralFailure(parsed), images, facts, coverage, bytes, book, at };
    const batchId = deps.ids.next();
    await deps.uow.run((tx) => saveStarted({ tx, deps, input, actor, batchId, started }));
    return { importBatchId: batchId };
  };

function requireTemplate(deps: StartImportDeps, input: StartImportInput): ImportTemplate {
  const template = deps.templates.find((item) => item.id === input.template);
  if (template === undefined) throw new ImportTemplateUnknownError();
  if (template.requiresFactory && input.factoryPartyId === undefined) throw new ImportFactoryRequiredError();
  return template;
}

async function readBytes(deps: StartImportDeps, fileId: EntityId): Promise<Uint8Array> {
  const bytes = await deps.files.read(fileId);
  if (bytes === undefined) throw new NotFoundError('文件', fileId);
  return bytes;
}

type ParsedPreview = {
  readonly parsed: ParsedImport;
  readonly factorySnapshot: { readonly factorySnapshotBaseline?: string; readonly factoryPreviewCurrentDay?: LocalDate };
};

async function parsedOf(input: {
  readonly deps: StartImportDeps;
  readonly input: StartImportInput;
  readonly template: ImportTemplate;
  readonly book: Awaited<ReturnType<StartImportDeps['workbooks']['read']>>;
  readonly at: string;
}): Promise<ParsedPreview> {
  if (input.template.id === 'po-master-v1') {
    const parsed = input.template.parse(input.book, { uploadedAt: input.at, factoryPartyId: input.input.factoryPartyId ?? null });
    if (parsed.template !== 'po-master-v1') throw new ImportTemplateUnknownError();
    const keys = previewLookupKeys(parsed.rows);
    const poMaster = await input.deps.uow.run((tx) => latestPoMaster(tx, keys));
    return { parsed: input.template.diff(parsed, { ...input.template.existingFrom([]), poMaster }), factorySnapshot: {} };
  }
  if (input.template.id === 'bom-v1') {
    const parsed = input.template.parse(input.book, { uploadedAt: input.at, factoryPartyId: null });
    if (parsed.template !== 'bom-v1') throw new ImportTemplateUnknownError();
    const barcodes = [...new Set(parsed.rows.filter((row) => row.skipReason === null).map((row) => row.payload.productBarcodeRaw))];
    const bomKeys = await input.deps.uow.run((tx) => tx.bomLines.listCurrentParts(barcodes));
    const diffed = input.template.diff(parsed, { ...input.template.existingFrom([]), bomKeys });
    if (diffed.template !== 'bom-v1') throw new ImportTemplateUnknownError();
    return { parsed: { ...diffed, bomBaseline: await bomBaseline(bomKeys) }, factorySnapshot: {} };
  }
  const context = await readContext(input);
  const parsed = parseChosen({
    templates: input.deps.templates,
    templateId: input.input.template,
    book: input.book,
    uploadedAt: input.at,
    factoryPartyId: input.input.factoryPartyId ?? null,
    ...(context.factoryName === null ? {} : { factoryNameRaw: context.factoryName }),
    existing: context.existing,
  });
  return { parsed, factorySnapshot: context.factorySnapshot };
}

async function imagesOf(input: { readonly deps: StartImportDeps; readonly template: ImportTemplate; readonly book: Awaited<ReturnType<StartImportDeps['workbooks']['read']>> }): Promise<readonly { readonly rowNo: number; readonly slot: 'inner' | 'outer'; readonly sha256: string }[]> {
  if (input.template.mountImages === undefined) return [];
  return input.template.mountImages(input.book, (imageBytes, fileName) => storeImage({ deps: input.deps, bytes: imageBytes, fileName }));
}

type Started = ParsedPreview & {
  readonly fingerprints: readonly ImportFingerprint[];
  readonly failure: string | null;
  readonly images: readonly { readonly rowNo: number; readonly slot: 'inner' | 'outer'; readonly sha256: string }[];
  readonly facts: ReturnType<ImportTemplate['factsOf']>;
  readonly procurement: Awaited<ReturnType<typeof procurementComparisonMetadata>>;
  readonly coverage: Awaited<ReturnType<typeof trustedCoverage>>;
  readonly bytes: Uint8Array;
  readonly book: Awaited<ReturnType<StartImportDeps['workbooks']['read']>>;
  readonly at: string;
};

async function saveStarted(input: { readonly tx: StartImportStores; readonly deps: StartImportDeps; readonly input: StartImportInput; readonly actor: Parameters<StartImport>[1]; readonly batchId: EntityId; readonly started: Started }): Promise<void> {
  await rejectUsedAttestation(input.tx, input.started.coverage.attestationId);
  const started = input.started;
  const parsed = started.parsed.template === 'batch-confirmed-arrival-v1' ? await previewConfirmedArrivals(input.tx, started.parsed) : started.parsed;
  const batch = batchOf({ id: input.batchId, fileId: input.input.fileId, template: input.input.template, factoryPartyId: input.input.factoryPartyId ?? null, coverage: started.coverage.coverage, ...(started.coverage.attestationId === undefined ? {} : { coverageAttestationId: started.coverage.attestationId }), ...(started.parsed.candidateKeyVersion === undefined ? {} : { candidateKeyVersion: started.parsed.candidateKeyVersion }), at: started.at, actorId: input.actor.id, bytes: started.bytes.byteLength, sheets: started.book.sheets.map((sheet) => ({ name: sheet.name, hidden: sheet.hidden })), modifiedAt: started.book.source.modifiedAt ?? null, ignoredSheets: started.facts.ignoredSheets, pendingLinks: started.facts.codeLinks.length, codeLinks: started.facts.codeLinks, fingerprints: started.fingerprints, images: started.images, failure: started.failure });
  const factoryValidation = 'requiredSheetIssues' in parsed && started.failure === null ? { factoryRequiredSheetsValidated: true } : {};
  const reportPeriod = factoryReportMetadata(started);
  await input.tx.imports.save({ ...batch, fileMeta: { ...batch.fileMeta, verifiedWorkbookSha256: batch.fileId, ...started.procurement, ...factoryValidation, ...started.factorySnapshot, ...reportPeriod, ...bomReviewOf(parsed, started.failure) } });
  const rows = importRowsOf({ batchId: input.batchId, parsed, ids: input.deps.ids });
  const staged = parsed.template === 'owner-map-v1' ? await prepareOwnerMapRows({ tx: input.tx, actor: input.actor, rows }) : rows;
  await input.tx.imports.saveRows(staged);
  await input.tx.audit.record(auditOf({ action: 'import.start', subject: { id: input.batchId }, ctx: { actor: input.actor, at: started.at, entity: '导入批次' } }));
}

function factoryReportMetadata({ coverage, factorySnapshot }: Started) {
  const { factoryReportDay, factoryRevision } = coverage;
  if (factoryReportDay === undefined) return {};
  const current = factorySnapshot.factoryPreviewCurrentDay;
  return { factoryReportDay, ...(factoryRevision === undefined ? {} : { factoryRevision }),
    ...(current !== undefined && factoryReportDay < current ? { factoryArchivePreview: true } : {}) };
}

async function rejectUsedAttestation(tx: StartImportStores, attestationId: string | undefined): Promise<void> {
  if (attestationId === undefined) return;
  if ((await tx.imports.list()).some((batch) => attestationIdOf(batch.fileMeta) === attestationId)) {
    throw new ValidationFailedError('导入覆盖声明已使用', { field: 'coverage' });
  }
}

function bomReviewOf(parsed: ParsedImport, failure: string | null) {
  return parsed.template === 'bom-v1' && failure === null ? { bomPreview: parsed.bomPreview, bomBaseline: parsed.bomBaseline } : {};
}

function bomIdentityFailure(parsed: ParsedImport): string | null {
  if (parsed.template !== 'bom-v1') return null;
  const missing = parsed.rows.find(({ payload, skipReason }) =>
    skipReason === null && (payload.productBarcodeRaw === '' || payload.partCodeRaw === ''),
  );
  return missing === undefined ? null : `工作表「${missing.sheetName}」第 ${missing.rowNo} 行缺少成品条码或子件条码，请补齐后重新上传。`;
}

function structuralFailure(parsed: ParsedImport): string | null {
  const headerError = '表头或必需的表找不到，不能当成导入成功';
  if ('requiredSheetIssues' in parsed && parsed.requiredSheetIssues.length > 0) return headerError;
  const rows = parsedRows(parsed);
  const hasHeaderOnFile = 'fileIssues' in parsed && parsed.fileIssues.some((issue) => issue.code === 'HEADER_NOT_FOUND');
  const hasHeaderOnRow = rows.some((row) => row.skipReason === 'HEADER_NOT_FOUND' || row.issues.some((issue) => issue.code === 'HEADER_NOT_FOUND'));
  const canImport = rows.some((row) => row.skipReason === null && row.action !== 'skip');
  if ((hasHeaderOnFile || hasHeaderOnRow) && !canImport) return headerError;
  return null;
}

function parsedRows(parsed: ParsedImport): readonly { readonly skipReason: string | null; readonly action: string | null; readonly issues: readonly { readonly code: string }[] }[] {
  if ('inTransit' in parsed) {
    return [...parsed.inTransit, ...parsed.shipments, ...parsed.stock, ...parsed.schedule, ...parsed.demand, ...parsed.packagingCombo, ...parsed.customerSupplied];
  }
  return parsed.rows;
}

function batchOf(input: { readonly id: EntityId; readonly fileId: EntityId; readonly template: TemplateId; readonly factoryPartyId: EntityId | null; readonly coverage?: import('@sw/domain').ImportCoverage; readonly coverageAttestationId?: string; readonly candidateKeyVersion?: string; readonly at: string; readonly actorId: EntityId; readonly bytes: number; readonly sheets: readonly { readonly name: string; readonly hidden: boolean }[]; readonly modifiedAt: string | null; readonly ignoredSheets: readonly string[]; readonly pendingLinks: number; readonly codeLinks: readonly { readonly fromCodeRaw: string; readonly toCodeRaw: string; readonly rowNo: number; readonly sheetName: string }[]; readonly fingerprints: readonly { readonly sheet: string; readonly rowNo: number; readonly fingerprint: string }[]; readonly images: readonly { readonly rowNo: number; readonly slot: 'inner' | 'outer'; readonly sha256: string }[]; readonly failure: string | null }) {
  const sourceKey = importSourceKey({ template: input.template, factoryPartyId: input.factoryPartyId });
  return {
    id: input.id,
    createdAt: input.at,
    updatedAt: input.at,
    fileId: input.fileId,
    template: input.template,
    factoryPartyId: input.factoryPartyId,
    coverage: input.coverage ?? 'full_snapshot',
    sourceKey,
    sourceFingerprint: sourceKey === null ? null : input.fileId,
    effectiveAt: sourceKey === null ? null : input.modifiedAt ?? input.at,
    supersededAt: null,
    status: input.failure === null ? 'parsed' as const : 'failed' as const,
    revision: 0,
    fileMeta: { bytes: input.bytes, sheets: input.sheets, coreXmlModifiedAt: input.modifiedAt, coverageAttestationId: input.coverageAttestationId ?? null, candidateKeyVersion: input.candidateKeyVersion ?? null, ignoredSheets: input.ignoredSheets, pendingLinks: input.pendingLinks, codeLinks: input.codeLinks, fingerprints: input.fingerprints, images: input.images },
    stats: {},
    decisions: { issueDecisions: {}, rowSkips: [], conflictResolutions: [] },
    createdBy: input.actorId,
    committedBy: null,
    committedAt: null,
    rolledBackBy: null,
    rolledBackAt: null,
    error: input.failure,
  };
}

type TrustedCoverage = {
  readonly coverage: ImportCoverage;
  readonly attestationId?: string;
  readonly factoryReportDay?: LocalDate;
  readonly factoryRevision?: FactoryReportRevision & { readonly issuer: string };
};

async function trustedCoverage(input: { readonly deps: StartImportDeps; readonly input: StartImportInput; readonly parsedCoverage: ImportCoverage; readonly bytes: Uint8Array; readonly at: string }): Promise<TrustedCoverage> {
  if (input.input.coverageAttestationToken === undefined) {
    if (input.parsedCoverage === 'partial') throw new ValidationFailedError('partial 导入缺少受信声明', { field: 'coverage' });
    return { coverage: input.parsedCoverage };
  }
  if (input.deps.coverageAttestation === undefined) throw new ValidationFailedError('未配置导入覆盖声明验证器', { field: 'coverage' });
  const attestation = await input.deps.coverageAttestation.verify({ token: input.input.coverageAttestationToken, now: input.at });
  const payloadSha256 = await sha256Hex(input.bytes);
  const sourceKey = importSourceKey({ template: input.input.template, factoryPartyId: input.input.factoryPartyId ?? null });
  if (!attestationMatches({ attestation, input: input.input, sourceKey, payloadSha256 })) {
    throw new ValidationFailedError('导入覆盖声明与文件或来源不匹配', { field: 'coverage' });
  }
  if (attestation === undefined) throw new ValidationFailedError('导入覆盖声明缺失', { field: 'coverage' });
  const coverage = importCoverageOf(attestation.coverage);
  const factoryReportDay = validateReportDay({ factoryReportDay: attestation.factoryReportDay, coverage, sourceKey });
  return { coverage, attestationId: attestation.attestationId, ...factoryPeriodOf({ attestation, factoryReportDay }) };
}

function factoryPeriodOf({ attestation, factoryReportDay }: {
  readonly attestation: import('@sw/domain').ImportCoverageAttestation; readonly factoryReportDay: LocalDate | undefined;
}) {
  if (factoryReportDay === undefined) return {};
  const revision = factoryRevisionOf(attestation);
  return { factoryReportDay, ...(revision === null ? {} : { factoryRevision: { ...revision, issuer: attestation.issuer } }) };
}

function validateReportDay({ factoryReportDay, coverage, sourceKey }: {
  readonly factoryReportDay: LocalDate | undefined; readonly coverage: ImportCoverage; readonly sourceKey: string | null;
}) {
  if (factoryReportDay !== undefined && (sourceKey === null || coverage !== 'full_snapshot')) {
    throw new ValidationFailedError('厂报业务日只适用于已声明工厂的完整快照', { field: 'coverage' });
  }
  return factoryReportDay;
}

function attestationMatches(input: { readonly attestation: import('@sw/domain').ImportCoverageAttestation | undefined; readonly input: StartImportInput; readonly sourceKey: string | null; readonly payloadSha256: string }): boolean {
  const attestation = input.attestation;
  return attestation !== undefined
    && attestation.template === input.input.template
    && attestation.factoryPartyId === (input.input.factoryPartyId ?? null)
    && attestation.sourceKey === input.sourceKey
    && attestation.payloadSha256 === input.payloadSha256;
}

const ZIP_P = 0x50;
const ZIP_K = 0x4b;

function nameOf(bytes: Uint8Array): string {
  return bytes[0] === ZIP_P && bytes[1] === ZIP_K ? 'upload.xlsx' : 'upload.csv';
}

async function readContext(input: { readonly deps: StartImportDeps; readonly template: ImportTemplate; readonly input: StartImportInput }) {
  return input.deps.uow.run(async (tx) => {
    const sourceKey = importSourceKey({ template: input.template.id, factoryPartyId: input.input.factoryPartyId ?? null });
    const active = await activePreviewBatches({ tx, template: input.template, input: input.input, sourceKey });
    const fingerprints = active.flatMap((batch) => storedFingerprints(batch.fileMeta));
    const existing = input.template.existingFrom(fingerprints);
    const factorySnapshot = sourceKey === null ? {} : snapshotContext(active);
    return { factoryName: await partyName(tx, input.input.factoryPartyId), existing, factorySnapshot };
  });
}

function snapshotContext(active: readonly ImportBatch[]): ParsedPreview['factorySnapshot'] {
  const current = factoryReportDayOf(active[0]?.fileMeta);
  return { factorySnapshotBaseline: factorySnapshotBaseline(active), ...(current === null ? {} : { factoryPreviewCurrentDay: current }) };
}

async function partyName(tx: StartImportStores, factoryPartyId: EntityId | undefined): Promise<string | null> {
  if (factoryPartyId === undefined) return null;
  const party = await tx.parties.find(factoryPartyId);
  return party === undefined ? null : party.displayName;
}

async function activePreviewBatches(input: {
  readonly tx: StartImportStores;
  readonly template: ImportTemplate;
  readonly input: StartImportInput;
  readonly sourceKey: string | null;
}): Promise<readonly ImportBatch[]> {
  return (await input.tx.imports.list()).filter((batch) =>
    batch.status === 'committed' && batch.template === input.template.id && batch.supersededAt == null
    && (input.sourceKey === null || batch.sourceKey === input.sourceKey)
    && (!input.template.requiresFactory || batch.factoryPartyId === (input.input.factoryPartyId ?? null)));
}

function storedFingerprints(value: unknown): ImportFingerprint[] {
  if (!isRecord(value) || !Array.isArray(value.fingerprints)) return [];
  return value.fingerprints.flatMap(fingerprintOf);
}

function fingerprintOf(value: unknown): ImportFingerprint[] {
  if (!isRecord(value) || typeof value.fingerprint !== 'string') return [];
  return [{ sheet: typeof value.sheet === 'string' ? value.sheet : '', rowNo: typeof value.rowNo === 'number' ? value.rowNo : 0, fingerprint: value.fingerprint }];
}

function attestationIdOf(value: unknown): string | undefined {
  if (!isRecord(value) || typeof value.coverageAttestationId !== 'string' || value.coverageAttestationId.trim() === '') return undefined;
  return value.coverageAttestationId;
}

async function storeImage({ deps, bytes, fileName }: { readonly deps: StartImportDeps; readonly bytes: Uint8Array; readonly fileName: string }): Promise<string> {
  const stored = await deps.files.put({ bytes, originalName: fileName, mime: mimeOf(fileName) });
  return stored.sha256;
}

function mimeOf(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase();
  if (ext === 'png') return 'image/png';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'webp') return 'image/webp';
  return 'application/octet-stream';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

