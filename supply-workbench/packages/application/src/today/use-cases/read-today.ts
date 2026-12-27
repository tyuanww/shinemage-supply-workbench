import { can, normalizeUnit, type LocalDate, type Settings } from '@sw/domain';
import { indexById } from '../policies/index-by-id.js';
import type { TodayCatalogScope, TodaySnapshot } from '../../ports/today-read-model.js';
import type { Actor } from '../../shared/actor.js';
import { authorize } from '../../shared/authorize.js';
import { firstBatchReadiness, isOpenForFirstBatch } from '../../shared/first-batch.js';
import type { GetTodayDeps } from '../boundary.js';
import { filterTodosForUser, projectTodos } from '../policies/index.js';
import { arrivalMemos } from '../policies/arrival-memos.js';
import type { PendingBatchRow, PendingBatchSource, TodayCatalog, TodayPageQuery, TodayQuery, TodoBatchSource, TodoBatchView, TodoLineView } from '../views.js';

type TodayProjection = {
  readonly asOf: LocalDate;
  readonly now: string;
  readonly settings: Settings;
  readonly catalog: TodayCatalog;
  readonly sources: readonly TodoBatchSource[];
  readonly pending: readonly PendingBatchRow[] | undefined;
  readonly projected: ReturnType<typeof filterTodosForUser>;
  readonly actor: Actor;
  readonly scope: TodayQuery['scope'];
  readonly loadFollowUps: TodaySnapshot['loadFollowUps'];
};

export type TodayRead = TodayProjection & {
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

export function withToday<T>(request: TodayRequest, read: (view: TodayRead) => T | Promise<T>): Promise<T> {
  return withTodayProjection(request, (projection) => {
    const { catalog } = projection;
    return read({
      ...projection,
      lines: indexById(catalog.lines),
      batches: indexById(catalog.batches),
      names: new Map(catalog.parties.map((party) => [party.id, party.displayName])),
    });
  });
}

export async function withTodayProjection<T>(
  { deps, input, actor, mode }: TodayRequest, read: (projection: TodayProjection) => T | Promise<T>,
): Promise<T> {
  authorize(actor, 'today.read');
  const access = catalogAccess(actor, { input, isPersonal: mode === 'personal' });
  const now = deps.clock.now();
  const asOf = deps.clock.today();
  const settings = await deps.settings.get();
  const scope = access.kind === 'all' ? 'all' : 'mine';
  return deps.today.withSnapshot({ today: asOf, scope: access }, ({ catalog, reviewCounts, uncommittedImports, candidates, loadFollowUps }) => {
    const available = access.kind === 'inbox' ? catalog.sources.filter((batch) => !batch.isLineCancelled) : catalog.sources;
    const sources = available.map((batch) => visibleReminder({ batch, actor, scope: access.buyerScope }));
    const { exceptions } = catalog;
    const projected = filterTodosForUser({
      todos: projectTodos({ input: { batches: sources, exceptions, reviewCounts, uncommittedImports }, today: asOf, now, settings }),
      actor, scope,
    });
    const pending = candidates === undefined ? undefined : pendingBatch({ candidates, actor, scope: access.buyerScope, warehouseId: settings.ownWarehousePartyId });
    return read({ asOf, now, settings, catalog, sources, pending, projected, actor, scope, loadFollowUps });
  });
}

function visibleReminder({ batch, actor, scope }: { readonly batch: TodoBatchSource; readonly actor: Actor; readonly scope: TodayQuery['scope'] }): TodoBatchSource {
  if (batch.nextFollowUpAt === undefined || scope === 'all' || batch.ownerUserId === actor.id) return batch;
  const fields = { ...batch };
  delete fields.nextFollowUpAt;
  return fields;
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
