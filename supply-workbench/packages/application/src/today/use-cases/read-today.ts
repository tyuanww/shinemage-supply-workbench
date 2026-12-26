import { can, normalizeUnit, type LocalDate, type Settings } from '@sw/domain';
import type { TodayCatalogScope, TodaySnapshot } from '../../ports/today-read-model.js';
import type { Actor } from '../../shared/actor.js';
import { authorize } from '../../shared/authorize.js';
import { firstBatchReadiness, isOpenForFirstBatch } from '../../shared/first-batch.js';
import type { GetTodayDeps } from '../boundary.js';
import { filterTodosForUser, projectTodos } from '../policies/index.js';
import { arrivalMemos } from '../policies/arrival-memos.js';
import type { PendingBatchRow, PendingBatchSource, TodayCatalog, TodayQuery, TodoBatchSource, TodoBatchView, TodoLineView } from '../views.js';

export type TodayRead = {
  readonly asOf: LocalDate;
  readonly now: string;
  readonly settings: Settings;
  readonly catalog: TodayCatalog;
  readonly sources: readonly TodoBatchSource[];
  readonly exceptions: TodayCatalog['exceptions'];
  readonly pending: readonly PendingBatchRow[] | undefined;
  readonly projected: ReturnType<typeof filterTodosForUser>;
  readonly lines: ReadonlyMap<string, TodoLineView>;
  readonly batches: ReadonlyMap<string, TodoBatchView>;
  readonly names: ReadonlyMap<string, string>;
  readonly actor: Actor;
  readonly scope: TodayQuery['scope'];
  readonly loadFollowUps: TodaySnapshot['loadFollowUps'];
};

function catalogAccess(actor: Actor, { kind, includePending }: {
  readonly kind: TodayCatalogScope['kind'];
  readonly includePending: boolean;
}): TodayCatalogScope {
  const actorId = actor.id;
  if (kind === 'personal') return { actorId, kind, buyerScope: 'mine', includeReview: false, includePending: false };
  const shared = { actorId, includeReview: can(actor, 'master.review'), includePending };
  if (kind === 'all' && can(actor, 'dashboard.read')) return { ...shared, kind, buyerScope: 'all' };
  return { ...shared, kind, buyerScope: 'mine' };
}

export async function withToday<T>({ deps, input, actor, mode }: {
  readonly deps: GetTodayDeps;
  readonly input: TodayQuery;
  readonly actor: Actor;
  readonly mode?: 'inbox' | 'personal';
}, read: (view: TodayRead) => T | Promise<T>): Promise<T> {
  authorize(actor, 'today.read');
  const access = catalogAccess(actor, { kind: mode ?? input.scope, includePending: input.includePending === true });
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
    const lines = indexById(catalog.lines);
    const batches = indexById(catalog.batches);
    const names = new Map(catalog.parties.map((party) => [party.id, party.displayName]));
    const pending = candidates === undefined ? undefined : pendingBatch({ candidates, actor, scope: access.buyerScope, warehouseId: settings.ownWarehousePartyId });
    return read({ asOf, now, settings, catalog, sources, exceptions, pending, projected, lines, batches, names, actor, scope, loadFollowUps });
  });
}

function visibleReminder({ batch, actor, scope }: { readonly batch: TodoBatchSource; readonly actor: Actor; readonly scope: TodayQuery['scope'] }): TodoBatchSource {
  if (scope === 'all' || batch.ownerUserId === actor.id) return batch;
  const { nextFollowUpAt, ...fields } = batch;
  return nextFollowUpAt === undefined ? batch : fields;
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

function indexById<T extends { readonly id: string }>(rows: readonly T[]): ReadonlyMap<string, T> {
  return new Map(rows.map((row) => [row.id, row]));
}
