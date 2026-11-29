import type { ImportBatch } from '@sw/domain';
import { saveFactoryCodeLinks } from '../commit/code-links.js';
import type { CommitContext } from '../commit/context.js';
import type { ImportBatchRepository } from '../../ports/import-batch-repository.js';
import type { CommitImportStores } from '../stores.js';
import { StateConflictError } from '../../shared/errors.js';
import { revisionOf, saveImportRevision } from './revision.js';

export type FactorySnapshotReplay = {
  readonly existing: ImportBatch;
};

export class FactorySnapshotReplayChanged extends Error {}

export async function prepareFactorySnapshot(ctx: CommitContext): Promise<FactorySnapshotReplay | undefined> {
  if (ctx.batch.template !== 'factory-progress-v1') return undefined;
  if (ctx.batch.coverage === 'partial') throw new StateConflictError('factory_partial_publication_unsupported');
  const before = await findFactorySnapshotReplay(ctx);
  if (before === undefined) await saveFactoryCodeLinks(ctx);
  if (ctx.batch.factoryPartyId !== null) await ctx.tx.factoryReports.lockSnapshotSource(ctx.batch.factoryPartyId);
  const replay = await findFactorySnapshotReplay(ctx);
  // 另一事务已发布同一快照，回滚本次预写的编码对照，再执行既有放弃流程。
  if (before === undefined && replay !== undefined) throw new FactorySnapshotReplayChanged();
  return replay;
}

async function findFactorySnapshotReplay(input: { readonly tx: CommitImportStores; readonly batch: ImportBatch }): Promise<FactorySnapshotReplay | undefined> {
  if (input.batch.template !== 'factory-progress-v1' || input.batch.sourceKey === null || input.batch.sourceKey === undefined) return undefined;
  const fingerprint = input.batch.sourceFingerprint ?? input.batch.fileId;
  const repo = input.tx.imports;
  const existing = repo.findFactorySnapshotReplay === undefined
    ? (await repo.list()).find((item) => item.id !== input.batch.id && item.status === 'committed'
      && item.template === 'factory-progress-v1' && item.sourceKey === input.batch.sourceKey && (item.sourceFingerprint ?? item.fileId) === fingerprint)
    : await repo.findFactorySnapshotReplay(input.batch);
  return existing === undefined ? undefined : { existing };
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

