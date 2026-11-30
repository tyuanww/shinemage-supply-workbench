import { factoryReportDayOf, factoryRevisionOf, type ImportBatch, type LocalDate } from '@sw/domain';
import { saveFactoryCodeLinks } from '../commit/code-links.js';
import type { CommitContext } from '../commit/context.js';
import type { ImportBatchRepository } from '../../ports/import-batch-repository.js';
import type { CommitImportStores } from '../stores.js';
import { StateConflictError } from '../../shared/errors.js';
import { revisionOf, saveImportRevision } from './revision.js';

type FactorySnapshotPlan =
  | { readonly kind: 'replay'; readonly existing: ImportBatch }
  | { readonly kind: 'publish' | 'history'; readonly active: readonly ImportBatch[] };

export class FactorySnapshotReplayChanged extends Error {}

export async function prepareFactorySnapshot(ctx: CommitContext): Promise<FactorySnapshotPlan | undefined> {
  if (ctx.batch.template !== 'factory-progress-v1') return undefined;
  if (ctx.batch.coverage === 'partial') throw new StateConflictError('factory_partial_publication_unsupported');
  const before = await findFactorySnapshotReplay(ctx);
  const day = factoryReportDayOf(ctx.batch.fileMeta);
  if (before === undefined && !await isEarlierPeriod(ctx, day)) await saveFactoryCodeLinks(ctx);
  if (ctx.batch.factoryPartyId !== null) await ctx.tx.factoryReports.lockSnapshotSource(ctx.batch.factoryPartyId);
  const replay = await findFactorySnapshotReplay(ctx);
  // 另一事务已发布同一快照，回滚本次预写的编码对照，再执行既有放弃流程。
  if (before === undefined && replay !== undefined) throw new FactorySnapshotReplayChanged();
  if (replay !== undefined) return { kind: 'replay', existing: replay };
  const active = await factorySnapshotPredecessors(ctx.tx.imports, ctx.batch);
  assertFactorySnapshotPreviewCurrent(ctx.batch, active);
  return { kind: await publicationKind({ ctx, active, day }), active };
}

async function isEarlierPeriod({ tx, batch }: CommitContext, day: LocalDate | null): Promise<boolean> {
  if (day === null) return false;
  const current = await factorySnapshotPredecessors(tx.imports, batch);
  const currentDay = factoryReportDayOf(current[0]?.fileMeta);
  return currentDay !== null && day < currentDay;
}

async function publicationKind({ ctx, active, day }: {
  readonly ctx: CommitContext; readonly active: readonly ImportBatch[]; readonly day: LocalDate | null;
}): Promise<'publish' | 'history'> {
  const currentDay = factoryReportDayOf(active[0]?.fileMeta);
  if (day === null) {
    if (currentDay !== null) throw new StateConflictError('factory_report_day_required');
    return 'publish';
  }
  if (active.length > 0 && currentDay === null) throw new StateConflictError('factory_report_day_baseline_required');
  validateRevision({ incoming: ctx.batch, head: await findFactoryPeriodHead(ctx, day) });
  return currentDay !== null && day < currentDay ? 'history' : 'publish';
}

function validateRevision({ incoming, head }: { readonly incoming: ImportBatch; readonly head: ImportBatch | undefined }) {
  if (head?.sourceKey === null) throw new StateConflictError('factory_report_day_baseline_required');
  const revision = factoryRevisionOf(incoming.fileMeta);
  if (revision === null) {
    if (head !== undefined) throw new StateConflictError('factory_report_period_revision_required');
    return;
  }
  if (head === undefined || head.id !== revision.replacesBatchId) throw new StateConflictError('factory_report_revision_changed');
  if ((head.sourceFingerprint ?? head.fileId) === (incoming.sourceFingerprint ?? incoming.fileId)) {
    throw new StateConflictError('factory_report_revision_no_change');
  }
}

async function findFactoryPeriodHead({ tx, batch }: CommitContext, day: LocalDate): Promise<ImportBatch | undefined> {
  const repo = tx.imports;
  if (repo.findFactoryPeriodHead !== undefined) return repo.findFactoryPeriodHead(batch, day);
  const factory = (await repo.list()).filter((item) => item.id !== batch.id && item.template === 'factory-progress-v1'
    && item.status === 'committed' && item.factoryPartyId === batch.factoryPartyId);
  const legacy = factory.find((item) => item.sourceKey == null);
  if (legacy !== undefined) return { ...legacy, sourceKey: null };
  const period = factory.filter((item) => item.sourceKey === batch.sourceKey && factoryReportDayOf(item.fileMeta) === day);
  const replaced = new Set(period.map((item) => factoryRevisionOf(item.fileMeta)?.replacesBatchId));
  return period.find((item) => !replaced.has(item.id));
}

async function findFactorySnapshotReplay(input: { readonly tx: CommitImportStores; readonly batch: ImportBatch }): Promise<ImportBatch | undefined> {
  if (input.batch.template !== 'factory-progress-v1' || input.batch.sourceKey === null || input.batch.sourceKey === undefined) return undefined;
  const fingerprint = input.batch.sourceFingerprint ?? input.batch.fileId;
  const day = factoryReportDayOf(input.batch.fileMeta);
  const revision = factoryRevisionOf(input.batch.fileMeta);
  const repo = input.tx.imports;
  const existing = repo.findFactorySnapshotReplay === undefined
    ? (await repo.list()).find((item) => item.id !== input.batch.id && item.status === 'committed'
      && item.template === 'factory-progress-v1' && item.sourceKey === input.batch.sourceKey && factoryReportDayOf(item.fileMeta) === day
      && (revision === null || factoryRevisionOf(item.fileMeta)?.replacesBatchId === revision.replacesBatchId)
      && (item.sourceFingerprint ?? item.fileId) === fingerprint)
    : await repo.findFactorySnapshotReplay(input.batch);
  return existing;
}

export async function factorySnapshotPredecessors(repo: ImportBatchRepository, batch: ImportBatch): Promise<readonly ImportBatch[]> {
  if (batch.template !== 'factory-progress-v1') return [];
  if (repo.listFactorySnapshotPredecessors !== undefined) return repo.listFactorySnapshotPredecessors(batch);
  const source = batch.sourceKey ?? null;
  return (await repo.list()).filter((item) => item.id !== batch.id
    && item.template === 'factory-progress-v1' && item.status === 'committed'
    && (item.sourceKey ?? null) === source
    && (source === null ? item.factoryPartyId === batch.factoryPartyId : (item.supersededAt ?? null) === null));
}

export function factorySnapshotBaseline(batches: readonly ImportBatch[]): string {
  return JSON.stringify(batches.map(({ id }) => id).sort());
}

export function assertFactorySnapshotPreviewCurrent(batch: ImportBatch, active: readonly ImportBatch[]): void {
  if (batch.template !== 'factory-progress-v1') return;
  const { fileMeta } = batch;
  if (typeof fileMeta !== 'object' || fileMeta === null) return;
  if ('factorySnapshotBaseline' in fileMeta && typeof fileMeta.factorySnapshotBaseline === 'string') {
    if (fileMeta.factorySnapshotBaseline !== factorySnapshotBaseline(active)) {
      throw new StateConflictError('factory_snapshot_preview_changed');
    }
  } else if ('sheets' in fileMeta) {
    throw new StateConflictError('factory_snapshot_preview_required');
  }
}

export async function retireFactorySnapshot(input: {
  readonly tx: CommitImportStores; readonly batch: ImportBatch; readonly at: string; readonly active: readonly ImportBatch[];
}): Promise<void> {
  if (input.batch.template !== 'factory-progress-v1') return;
  const source = input.batch.sourceKey ?? null;
  await input.tx.factoryReports.lockSnapshotOrders({
    incomingBatchId: input.batch.id, previousBatchIds: input.active.map((item) => item.id), onlyEffectivePrevious: source === null,
  });
  if (source === null) return;
  for (const previous of input.active) {
    const next = { ...previous, revision: revisionOf(previous.revision) + 1, supersededAt: input.at, updatedAt: input.at };
    await saveImportRevision({ repo: input.tx.imports, next, expectedRevision: revisionOf(previous.revision) });
  }
}

