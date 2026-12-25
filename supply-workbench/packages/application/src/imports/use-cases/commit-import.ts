import type { ImportBatch, ImportRow } from '@sw/domain';
import type { CommitImport, CommitImportDeps } from '../boundary.js';
import type { CommitContext } from '../commit/context.js';
import type { CommitImportStores } from '../stores.js';
import { canTransitionImport } from '@sw/domain';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { ImportHasConflictsError, StateConflictError } from '../../shared/errors.js';
import { retryOrderLineLock } from '../../shared/locked-order-lines.js';
import { revisionOf, saveImportRevision } from './revision.js';
import { refreshLockedLineProjections } from '../../shared/line-projection.js';
import { FinishedOrderAppeared } from '../commit/po-master-writes.js';
import { FactorySnapshotReplayChanged, prepareFactorySnapshot, retireFactorySnapshot } from './factory-snapshots.js';
import { refreshLatestImportPresence } from './po-presence.js';

export const makeCommitImport =
  (deps: CommitImportDeps): CommitImport =>
  async (input, actor) => {
    authorize(actor, 'imports.write');
    const commit = () => retryOrderLineLock(deps.uow, {
      run: (tx) => commitBatch({ tx, input, actor, clock: deps.clock, executors: deps.executors }), waitUow: deps.waitUow,
    });
    try {
      await commit();
    } catch (error) {
      if (!(error instanceof FactorySnapshotReplayChanged || error instanceof FinishedOrderAppeared)) throw error;
      await commit();
    }
    return { importBatchId: input.importBatchId };
  };

async function commitBatch({ tx, input, actor, clock, executors }: {
  readonly tx: CommitImportStores;
  readonly input: Parameters<CommitImport>[0];
  readonly actor: Parameters<CommitImport>[1];
  readonly clock: CommitImportDeps['clock'];
  readonly executors: CommitImportDeps['executors'];
}): Promise<void> {
  const batch = await lockedBatch(tx, input.importBatchId);
  if (!canTransitionImport(batch.status, 'commit')) throw new StateConflictError(batch.status);
  const startedAt = clock.now();
  const revision = revisionOf(batch.revision) + 1;
  const procurementReplay = batch.template === 'po-master-v1' ? await tx.procurement?.originalBatchId(batch.fileId) ?? null : null;
  if (procurementReplay !== null) {
    const at = startedAt;
    const discarded = { ...batch, revision, status: 'discarded' as const, fileMeta: { ...metadata(batch.fileMeta), procurementReplayOf: procurementReplay }, error: null, updatedAt: at };
    await saveImportRevision({ repo: tx.imports, next: discarded, expectedRevision: input.expectedRevision });
    await tx.audit.record(auditOf({ action: 'import.discard', subject: discarded, ctx: { actor, at, before: batch, after: discarded, entity: '导入批次' } }));
    return;
  }
  const rows = await committableRows({ tx, batch });
  const factory = await prepareFactorySnapshot({ tx, batch, rows, at: startedAt, actor });
  const at = batch.template === 'factory-progress-v1' ? clock.now() : startedAt;
  if (factory?.kind === 'replay') {
    const discarded = { ...batch, revision, status: 'discarded' as const, error: `重复快照，已复用 ${factory.existing.id}`,
      fileMeta: { ...metadata(batch.fileMeta), factoryReplayOf: factory.existing.id }, updatedAt: at };
    await saveImportRevision({ repo: tx.imports, next: discarded, expectedRevision: input.expectedRevision });
    return;
  }
  await commitApplied({ tx, batch, rows, at, actor, executors, factory, revision, expectedRevision: input.expectedRevision });
}

async function commitApplied({ tx, batch, rows, at, actor, executors, factory, revision, expectedRevision }: {
  readonly tx: CommitImportStores;
  readonly batch: ImportBatch;
  readonly rows: readonly ImportRow[];
  readonly at: string;
  readonly actor: Parameters<CommitImport>[1];
  readonly executors: CommitImportDeps['executors'];
  readonly factory: Awaited<ReturnType<typeof prepareFactorySnapshot>>;
  readonly revision: number;
  readonly expectedRevision: Parameters<CommitImport>[0]['expectedRevision'];
}): Promise<void> {
  if (!await tx.imports.lockRevision(batch.id, revisionOf(batch.revision))) throw new StateConflictError('revision');
  const isHistorical = factory?.kind === 'history';
  await applyImport({ tx, batch, rows, at, actor, executors, ...(factory?.kind === 'publish' ? { activeFactory: factory.active } : {}),
    factoryExecution: isHistorical ? { isFactoryHistoryOnly: true } : {} });
  const archived = isHistorical ? { supersededAt: at, fileMeta: { ...metadata(batch.fileMeta), factoryHistoryOnly: true, pendingLinks: 0 } } : {};
  const committed = { ...batch, ...archived, revision, status: 'committed' as const, committedBy: actor.id, committedAt: at, error: null, updatedAt: at };
  await saveImportRevision({ repo: tx.imports, next: committed, expectedRevision });
  await tx.audit.record(auditOf({ action: 'import.commit', subject: committed, ctx: { actor, at, entity: '导入批次' } }));
}

async function lockedBatch(tx: CommitImportStores, id: string): Promise<ImportBatch> {
  const batch = await tx.imports.get(id);
  if (batch.template !== 'po-master-v1' || tx.procurement === undefined) return batch;
  await tx.procurement.lockCommit();
  return tx.imports.get(id);
}

function metadata(value: unknown): object {
  return typeof value === 'object' && value !== null ? value : {};
}

async function committableRows({ tx, batch }: { readonly tx: CommitImportStores; readonly batch: ImportBatch }): Promise<readonly ImportRow[]> {
  const rows = await tx.imports.listRows(batch.id);
  const conflicts = rows.filter((row) => row.action === 'conflict');
  if (conflicts.length > 0) throw new ImportHasConflictsError(conflicts.length);
  return rows;
}

async function applyImport({ tx, batch, rows, at, actor, executors, activeFactory, factoryExecution }: {
  readonly tx: CommitImportStores;
  readonly batch: ImportBatch;
  readonly rows: readonly ImportRow[];
  readonly at: string;
  readonly actor: Parameters<CommitImport>[1];
  readonly executors: CommitImportDeps['executors'];
  readonly activeFactory?: readonly ImportBatch[];
  readonly factoryExecution: Pick<CommitContext, 'isFactoryHistoryOnly'>;
}): Promise<void> {
  const executor = executors.find((item) => item.template === batch.template);
  if (executor === undefined) throw new Error(`没有提交执行器 ${batch.template}`);
  const previous = batch.sourceKey == null ? undefined : activeFactory?.[0];
  const result = await executor.run({ tx, batch, rows, at, actor, ...(previous === undefined ? {} : { previousFactorySnapshotId: previous.id }),
    ...factoryExecution });
  if (activeFactory !== undefined) await retireFactorySnapshot({ tx, batch, at, active: activeFactory });
  if (batch.template === 'po-master-v1' && result.presentLineIds.length > 0) {
    await refreshLatestImportPresence({ batch, imports: tx.imports, orderLines: tx.orderLines, present: new Set(result.presentLineIds), at });
  }
  const ids = [...new Set(result.affectedLineIds)].sort();
  if (ids.length > 0) await refreshLockedLineProjections(tx, await tx.orderLines.lockForImport(ids));
}
