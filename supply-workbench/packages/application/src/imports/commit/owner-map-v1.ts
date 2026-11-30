import { entityId, type ImportRow, type OrderLine } from '@sw/domain';
import { applyOwnerAssignment, assertCanAssignOwner } from '../../shared/owner-assignment.js';
import { authorize } from '../../shared/authorize.js';
import { StateConflictError } from '../../shared/errors.js';
import { assertOwnerMapPreview, conflictingOwnerMapPos, ownerMapInput, ownerMapLines, ownerMapOwner, type OwnerMapInput } from '../owner-map-review.js';
import type { CommitContext, CommitResult } from './context.js';

export async function commitOwnerMap(ctx: CommitContext): Promise<CommitResult> {
  authorize(ctx.actor, 'lines.write');
  const sources = ctx.rows.map((row) => ({ row, input: ownerMapInput(row) }));
  if (conflictingOwnerMapPos(sources.map(({ input }) => input)).size > 0) throw new StateConflictError('OWNER_MAP_CONFLICTING_NAMES');
  const affected: string[] = [];
  const seen = new Set<string>();
  for (const { row, input } of sources) {
    if (input === null || seen.has(input.po)) continue;
    seen.add(input.po);
    affected.push(...await assignMapping(ctx, { row, input }));
  }
  return { affectedLineIds: affected, presentLineIds: [] };
}

async function assignMapping(ctx: CommitContext, { row, input }: { readonly row: ImportRow; readonly input: OwnerMapInput }): Promise<readonly string[]> {
  const lines: OrderLine[] = [];
  for (const previous of await ownerMapLines(ctx.tx, input.po)) {
    const line = await ctx.tx.orderLines.lock(previous.id, { noWait: true });
    lines.push(line);
  }
  const desired = await ownerMapOwner({ tx: ctx.tx, name: input.name, batchId: ctx.batch.id });
  await assertOwnerMapPreview({ tx: ctx.tx, row, current: lines, target: desired });
  for (const line of lines) {
    assertCanAssignOwner(ctx.actor, line);
    await applyOwnerAssignment({ tx: ctx.tx, nextId: () => entityId(`owner-map:${ctx.batch.id}:${line.id}`), at: ctx.at, line, desired });
  }
  return lines.map(({ id }) => id);
}
