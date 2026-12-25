import { entityId, type ImportBatch, type ImportRow } from '../../packages/domain/src/index.js';
import {
  auditRepository, createUnitOfWork, factoryReportRepository, importBatchRepository, placeholderStores,
  productContactRepository, productImageRepository, productRepository, requireDatabase, type AppDatabase,
} from '../../packages/persistence/src/index.js';
import { aUser, FixedClock } from '../../packages/testkit/src/index.js';
import { makeCommitImport } from '../application/commit-import-fixture.js';

export const at = '2026-10-12T00:00:00.000Z';
export const actor = aUser({ id: entityId('bulk-buyer'), roles: ['buyer'] });

export function commitWith(db: AppDatabase) {
  const uow = createUnitOfWork(db, (tx) => {
    const txdb = requireDatabase(tx);
    return {
      ...placeholderStores(), imports: importBatchRepository(txdb), factoryReports: factoryReportRepository(txdb),
      products: productRepository(txdb), productImages: productImageRepository(txdb),
      productContacts: productContactRepository(txdb), audit: auditRepository(txdb),
    };
  });
  const commit = makeCommitImport({ uow, clock: new FixedClock(at) });
  return (batch: ImportBatch) => commit({ importBatchId: batch.id, expectedRevision: 1 }, actor);
}

export function preview(id: string, { template, fileMeta = {} }: {
  readonly template: 'factory-progress-v1' | 'product-archive-v1';
  readonly fileMeta?: unknown;
}): ImportBatch {
  const factoryPartyId = template === 'factory-progress-v1' ? entityId('bulk-factory') : null;
  return {
    id: entityId(id), createdAt: at, updatedAt: at, fileId: entityId(id), template, factoryPartyId,
    sourceKey: factoryPartyId === null ? null : `factory-progress-v1:${factoryPartyId}`,
    sourceFingerprint: id, effectiveAt: at, supersededAt: null, status: 'parsed', coverage: 'full_snapshot',
    revision: 1, fileMeta, stats: {}, decisions: {}, createdBy: actor.id, committedBy: null, committedAt: null,
    rolledBackBy: null, rolledBackAt: null, error: null,
  };
}

export function previewRow(batch: ImportBatch, { rowNo, sheetName, parsed }: {
  readonly rowNo: number;
  readonly sheetName: string;
  readonly parsed: unknown;
}): ImportRow {
  return {
    id: entityId(`${batch.id}:${rowNo}`), importBatchId: batch.id, sheetName, rowNo, raw: {},
    parsed, issues: [], action: 'create', targetId: null, skipReason: null,
  };
}
