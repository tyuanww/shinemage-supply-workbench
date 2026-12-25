import type { ImportRowDecision } from '../../ports/import-batch-repository.js';
import type { SaveImportDecisions, SaveImportDecisionsDeps } from '../boundary.js';
import { canTransitionImport, parseOrderLineId } from '@sw/domain';
import type { ImportDecisions } from '../views.js';
import { auditOf } from '../../shared/audit.js';
import { authorize } from '../../shared/authorize.js';
import { StateConflictError, ValidationFailedError } from '../../shared/errors.js';
import { revisionOf, saveImportRevision } from './revision.js';

export const makeSaveImportDecisions =
  (deps: SaveImportDecisionsDeps): SaveImportDecisions =>
  async (input, actor) => {
    authorize(actor, 'imports.write');
    const at = deps.clock.now();
    await deps.uow.run(async (tx) => {
      const before = await tx.imports.get(input.importBatchId);
      if (before.template === 'owner-map-v1') {
        authorize(actor, 'lines.write');
        throw new ValidationFailedError('请修正负责人映射表后重新上传');
      }
      if (before.template === 'bom-v1') throw new ValidationFailedError('请修正 BOM 完整清单后重新上传');
      if (before.template === 'batch-confirmed-arrival-v1') throw new ValidationFailedError('请修正确认日表后重新上传');
      if (!canTransitionImport(before.status, 'decide')) throw new StateConflictError(before.status);
      const previous = decisionsOf(before.decisions);
      const decisions = mergeDecisions({ previous, patch: input.decisions });
      const after = { ...before, revision: revisionOf(before.revision) + 1, decisions, updatedAt: at };
      await saveImportRevision({ repo: tx.imports, next: after, expectedRevision: input.expectedRevision });
      const changes = changedRowDecisions(previous, decisions);
      if (changes.length > 0) await tx.imports.applyRowDecisions(before.id, changes);
      await tx.audit.record(auditOf({ action: 'import.decide', subject: after, ctx: { actor, at, before, after, entity: '导入批次' } }));
    });
    return { importBatchId: input.importBatchId };
  };

function changedRowDecisions(previous: ImportDecisions, next: ImportDecisions): ImportRowDecision[] {
  const previousSkips = new Map(previous.rowSkips.map(({ rowId, reason }) => [rowId, reason]));
  const previousTargets = new Map(previous.conflictResolutions.map(({ rowId, targetOrderLineId }) => [rowId, targetOrderLineId]));
  const skips = new Map(next.rowSkips.map(({ rowId, reason }) => [rowId, reason]));
  const targets = new Map(next.conflictResolutions.map(({ rowId, targetOrderLineId }) => [rowId, entityIdOf(targetOrderLineId)]));
  const changes: ImportRowDecision[] = [];
  for (const [rowId, skipReason] of skips) {
    if (previousSkips.get(rowId) !== skipReason) changes.push({ rowId, action: 'skip', skipReason });
  }
  for (const [rowId, targetId] of targets) {
    if (skips.has(rowId) || previousTargets.get(rowId) === targetId) continue;
    changes.push(targetId === null ? { rowId, action: 'create', targetId } : { rowId, action: 'update', targetId });
  }
  return changes;
}

function entityIdOf(value: string | null) {
  if (value === null) return null;
  const parsed = parseOrderLineId(value);
  if (!parsed.ok) throw new Error('冲突目标订单行编号无效');
  return parsed.value;
}

/** 已保存的决定按 rowId 合并：本次输入的同 rowId 项覆盖旧项，本次空数组不清旧项。 */
function mergeDecisions({ previous, patch }: { readonly previous: ImportDecisions; readonly patch: ImportDecisions }): ImportDecisions {
  return {
    issueDecisions: { ...previous.issueDecisions, ...patch.issueDecisions },
    rowSkips: mergeByRowId(previous.rowSkips, patch.rowSkips),
    conflictResolutions: mergeByRowId(previous.conflictResolutions, patch.conflictResolutions),
  };
}

function mergeByRowId<T extends { readonly rowId: string }>(before: readonly T[], patch: readonly T[]): readonly T[] {
  if (patch.length === 0) return before;
  const merged = new Map(before.map((item) => [item.rowId, item] as const));
  for (const item of patch) merged.set(item.rowId, item);
  return [...merged.values()];
}

function decisionsOf(value: unknown): ImportDecisions {
  if (!isRecord(value)) return { issueDecisions: {}, rowSkips: [], conflictResolutions: [] };
  return {
    issueDecisions: issueDecisionsOf(value.issueDecisions),
    rowSkips: skipsOf(value.rowSkips),
    conflictResolutions: resolutionsOf(value.conflictResolutions),
  };
}

function issueDecisionsOf(value: unknown): ImportDecisions['issueDecisions'] {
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
