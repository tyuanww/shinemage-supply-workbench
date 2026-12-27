import { can, normalizeUnit, type LocalDate, type Settings } from '@sw/domain';
import { indexById } from '../policies/index-by-id.js';
import type { TodayCatalogScope, TodaySnapshot } from '../../ports/today-read-model.js';
import type { Actor } from '../../shared/actor.js';
import { authorize } from '../../shared/authorize.js';
import { firstBatchReadiness, isOpenForFirstBatch } from '../../shared/first-batch.js';
import type { GetTodayDeps } from '../boundary.js';
import { filterTodosForUser, projectTodos } from '../policies/index.js';
import { projectBadgeTodos, type ProjectedTodo } from '../policies/project-todos.js';
import { arrivalMemos } from '../policies/arrival-memos.js';
import type { PendingBatchRow, PendingBatchSource, TodayCatalog, TodayPageQuery, TodayQuery, TodoBatchFacts, TodoBatchSource, TodoBatchView, TodoInput, TodoLineView } from '../views.js';

export type TodayRead = {
  readonly asOf: LocalDate;
  readonly now: string;
  readonly settings: Settings;
  readonly catalog: TodayCatalog;
  readonly sources: readonly TodoBatchSource[];
  readonly pending: readonly PendingBatchRow[] | undefined;
  readonly projected: ProjectedTodo[];
  readonly actor: Actor;
  readonly scope: TodayQuery['scope'];
  readonly loadFollowUps: TodaySnapshot['loadFollowUps'];
  readonly lines: ReadonlyMap<string, TodoLineView>;
  readonly batches: ReadonlyMap<string, TodoBatchView>;
  readonly names: ReadonlyMap<string, string>;
};

type ReadQuery = TodayQuery & Pick<TodayPageQuery, 'inbox' | 'focusId'>;

function catalogAccess(actor: Actor, { input, isPersonal }: { readonly input: ReadQuery; readonly isPersonal: boolean }): TodayCatalogScope {
  const actorId = actor.id;
  if (isPersonal) return { actorId, kind: 'personal', buyerScope: 'mine', includeReview: false, includePending: false };
  const shared = { actorId, includeReview: can(actor, 'master.review'), includePending: input.includePending === true };
  if (input.inbox !== undefined) {
    const shouldSummarize = input.inbox !== 'unassigned' && input.focusId === undefined;
    return { ...shared, kind: 'inbox', buyerScope: 'mine', ...(shouldSummarize ? { unassigned: 'counts' } : {}) };
  }
  const kind = input.scope;
  if (kind === 'all' && can(actor, 'dashboard.read')) return { ...shared, kind, buyerScope: 'all' };
  return { ...shared, kind, buyerScope: 'mine' };
}

type TodayRequest = {
  readonly deps: GetTodayDeps;
  readonly input: ReadQuery;
  readonly actor: Actor;
  readonly mode?: 'personal';
};

export async function withToday<T>(
  { deps, input, actor, mode }: TodayRequest, read: (view: TodayRead) => T | Promise<T>,
): Promise<T> {
  const context = await readContext(deps, actor);
  const access = catalogAccess(actor, { input, isPersonal: mode === 'personal' });
  const scope = access.kind === 'all' ? 'all' : 'mine';
  return deps.today.withSnapshot({ today: context.asOf, scope: access }, ({ catalog, reviewCounts, uncommittedImports, candidates, loadFollowUps }) => {
    const available = access.kind === 'inbox' ? catalog.sources.filter((batch) => !batch.isLineCancelled) : catalog.sources;
    const sources = visibleReminders(available, { actor, scope: access.buyerScope });
    const projected = projectVisible({ ...context, actor, scope, input: { batches: sources, exceptions: catalog.exceptions, reviewCounts, uncommittedImports } });
    const pending = candidates === undefined ? undefined : pendingBatch({ candidates, actor, scope: access.buyerScope, warehouseId: context.settings.ownWarehousePartyId });
    return read({
      ...context, catalog, sources, pending, projected, actor, scope, loadFollowUps,
      lines: indexById(catalog.lines),
      batches: indexById(catalog.batches),
      names: new Map(catalog.parties.map((party) => [party.id, party.displayName])),
    });
  });
}

export async function readBadgeProjection({ deps, actor, knownUnassignedItemLimit }: Pick<TodayRequest, 'deps' | 'actor'> & {
  readonly knownUnassignedItemLimit: number;
}) {
  const context = await readContext(deps, actor);
  const scope: TodayQuery['scope'] = can(actor, 'dashboard.read') ? 'all' : 'mine';
  const input = await deps.today.loadBadgeInput({
    today: context.asOf, knownUnassignedItemLimit,
    scope: { kind: scope, actorId: actor.id, includeReview: can(actor, 'master.review') },
  });
  const batches = visibleReminders(input.batches, { actor, scope });
  const todos = projectBadgeTodos({ today: context.asOf, now: context.now, settings: context.settings, input: { ...input, batches } });
  return { scope, projected: filterTodosForUser({ todos, actor, scope }) };
}

async function readContext(deps: GetTodayDeps, actor: Actor) {
  authorize(actor, 'today.read');
  const now = deps.clock.now();
  const asOf = deps.clock.today();
  return { asOf, now, settings: await deps.settings.get() };
}

function projectVisible({ input, asOf, now, settings, actor, scope }:
Pick<TodayRead, 'asOf' | 'now' | 'settings' | 'actor' | 'scope'> & { readonly input: TodoInput }) {
  return filterTodosForUser({ todos: projectTodos({ input, today: asOf, now, settings }), actor, scope });
}

type ReminderAccess = Pick<TodayRead, 'actor' | 'scope'>;

function visibleReminders(batches: readonly TodoBatchSource[], access: ReminderAccess): readonly TodoBatchSource[];
function visibleReminders(batches: readonly TodoBatchFacts[], access: ReminderAccess): readonly TodoBatchFacts[];
function visibleReminders(batches: readonly TodoBatchFacts[], { actor, scope }: ReminderAccess): readonly TodoBatchFacts[] {
  if (scope === 'all') return batches;
  return batches.map((batch) => {
    if (batch.nextFollowUpAt === undefined || batch.ownerUserId === actor.id) return batch;
    const fields = { ...batch };
    delete fields.nextFollowUpAt;
    return fields;
  });
}

export function readArrivals(read: TodayRead) {
  const { catalog, batches, actor, scope, asOf, lines, names } = read;
  return arrivalMemos({ sources: catalog.sources, batches, actor, scope, today: asOf, lines, names });
}

function pendingBatch({ candidates, actor, scope, warehouseId }: {
  readonly candidates: readonly PendingBatchSource[];
  readonly actor: Actor;
  readonly scope: TodayQuery['scope'];
  readonly warehouseId: string | null;
}): PendingBatchRow[] {
  const canWrite = can(actor, 'lines.write');
  return candidates.flatMap((line) => {
    const isOwner = line.buyerUserId === actor.id;
    if ((scope === 'mine' && !isOwner) || !isOpenForFirstBatch(line, line.reportedStatus)) return [];
    const readiness = firstBatchReadiness({ line, warehouseId: line.receiverIsOwnWarehouse ? warehouseId : null });
    return [{
      orderLineId: line.orderLineId,
      poRaw: line.poRaw,
      nameRaw: line.nameRaw,
      qtyOrdered: line.qtyOrdered,
      unit: normalizeUnit(line.unit),
      missingFields: readiness.kind === 'detail' ? readiness.missingFields : [],
      action: isOwner && canWrite ? readiness.kind : 'detail',
    }];
  });
}
