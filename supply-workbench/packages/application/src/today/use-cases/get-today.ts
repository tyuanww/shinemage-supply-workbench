import type { TodoReason } from '@sw/domain';
import type { Actor } from '../../shared/actor.js';
import { authorize } from '../../shared/authorize.js';
import type { GetToday, GetTodayDeps } from '../boundary.js';
import { actionDay, calendarOf, inboxFocus, isScheduled, isUnscheduledUnshipped, projectInboxes } from '../policies/inboxes.js';
import type { PersonalTodayQuery, PersonalTodayResponse, TodayChaseQuery, TodayChaseRow, TodayFactory, TodayInbox, TodayPageQuery, TodayPageResponse, TodayPaging, TodayQuery, TodayResponse, TodoBatchView, TodoLineView } from '../views.js';
import { withToday, readArrivals, readBadgeProjection, type TodayRead } from './read-today.js';
import { isKnownReason, itemViews, knownReasons, lookup } from './today-items.js';

const ITEM_LIMIT = 500;
const HIGH_PRIORITY = 2;

export function makeGetToday(deps: GetTodayDeps): GetToday {
  const get = (input: TodayQuery, actor: Actor): Promise<TodayResponse> => withToday({ deps, input, actor }, (read) => {
    const matched = matchReasons(read.projected, input.reasons);
    const shown = matched.slice(0, ITEM_LIMIT);
    return responseOf({ read, shown, counts: countsOf(matched), truncated: shown.length < matched.length });
  });
  return Object.assign(get, {
    badge: async (actor: Actor) => {
      const { scope, projected } = await readBadgeProjection({ deps, actor, knownUnassignedItemLimit: ITEM_LIMIT + 1 });
      return { scope, urgent: projected.length > ITEM_LIMIT ? null : countUrgent(projected) };
    },
    page: (input: TodayPageQuery, actor: Actor) => withToday({
      deps, input, actor,
    }, (read) => pageOf({ read, input, timeZone: deps.timeZone })),
    personal: (input: PersonalTodayQuery, actor: Actor) => withToday({
      deps, input: { scope: 'mine' }, actor, mode: 'personal',
    }, (read) => personalPage({ read, input, timeZone: deps.timeZone })),
    chase: async (input: TodayChaseQuery, actor: Actor): Promise<readonly TodayChaseRow[]> => {
      if (input.inbox !== undefined && input.inbox !== 'today') {
        authorize(actor, 'today.read');
        return [];
      }
      return withToday({
        deps, input: { ...input, scope: 'mine' }, actor,
      }, (read) => {
        const items = input.inbox === undefined ? read.projected : readInboxes({ read, inbox: input.inbox, work: input.work }).items;
        const candidates = input.itemId === undefined ? items : items.filter((item) => item.id === input.itemId);
        const { matched } = matchPage({ items: candidates, input, read, timeZone: deps.timeZone });
        return chaseRows({ items: matched, read, factoryId: input.factoryId });
      });
    },
  });
}

type Projected = TodayRead['projected'][number];
type ComparableTodo = Projected & { readonly remaining: { readonly unshippedQty: number } };

function countUrgent(items: readonly Pick<Projected, 'severity'>[]): number {
  return items.reduce((count, item) => count + (item.severity >= HIGH_PRIORITY ? 1 : 0), 0);
}

function readInboxes({ read, inbox, work, memos = readArrivals(read) }: {
  readonly read: TodayRead;
  readonly inbox: TodayInbox;
  readonly work: TodayPageQuery['work'];
  readonly memos?: TodayResponse['arrivalMemos'];
}) {
  return projectInboxes({ projected: read.projected, sources: read.sources, actorId: read.actor.id, memos, inbox, work,
    ctx: { today: read.asOf, now: Date.parse(read.now), settings: read.settings } });
}

function showsPending(input: TodayPageQuery, isCurrentDay: boolean): boolean {
  return input.inbox === undefined || (input.inbox === 'today' && input.work === undefined
    && input.reasons === undefined && isCurrentDay && input.sort.kind === 'urgency');
}

function matchReasons(items: readonly Projected[], reasons: TodayQuery['reasons']): readonly Projected[] {
  if (reasons === undefined) return items;
  const selected = new Set<string>(reasons);
  return items.filter((item) => item.reasons.some((reason) => selected.has(reason)));
}

function selectItems(items: readonly Projected[], { sort, inbox }: Pick<TodayPageQuery, 'sort' | 'inbox'>): readonly Projected[] {
  if (sort.kind === 'urgency') return items;
  const comparable = items.filter((item): item is ComparableTodo =>
    item.remaining?.unit === sort.unit && item.remaining.unshippedQty !== null);
  return inbox === 'scheduled' ? comparable : comparable.sort((left, right) => right.remaining.unshippedQty - left.remaining.unshippedQty);
}

async function responseOf({ read, shown, counts, truncated, memos = readArrivals(read), includePending = true, useOriginalReminders = false }: {
  readonly read: TodayRead;
  readonly shown: readonly Projected[];
  readonly counts: TodayResponse['counts'];
  readonly truncated: boolean;
  readonly memos?: TodayResponse['arrivalMemos'];
  readonly includePending?: boolean;
  readonly useOriginalReminders?: boolean;
}): Promise<TodayResponse> {
  const { asOf, pending } = read;
  return {
    asOf,
    counts,
    items: await itemViews({ read, shown, useOriginalReminders }),
    ...(!includePending || pending === undefined ? {} : { pendingBatch: pending }),
    arrivalMemos: memos,
    truncated,
  };
}

async function pageOf({ read, input, timeZone }: { readonly read: TodayRead; readonly input: TodayPageQuery; readonly timeZone: string }): Promise<TodayPageResponse> {
  const { items, chaseScope, inboxFollowUpCounts, extras, memos, scheduledForCalendar, internalNotes } = pageScope({ read, input, timeZone });
  const { candidates, matched, reasonScope, calendar } = matchPage({ items, input, read, timeZone });
  const reasonCounts = countsOf(reasonScope);
  const counts = matched === reasonScope ? reasonCounts : countsOf(matched);
  const followUpCounts = inboxFollowUpCounts ?? countFollowUps(read.projected, reasonScope === read.projected ? reasonCounts : undefined);
  const { number, size } = input.page;
  const page = locatePage({ matched, number, size, focusId: input.focusId });
  const start = (page - 1) * size;
  const shown = matched.slice(start, start + size);
  const chase = chaseSummary({ items: input.inbox === 'scheduled' ? [] : matched, read });
  return {
    ...await responseOf({ read, counts, shown, truncated: false, memos: memos(shown), useOriginalReminders: input.inbox !== undefined,
      includePending: showsPending(input, calendar === undefined || calendar.date === read.asOf) }),
    paging: {
      page, pageSize: size, total: matched.length,
      urgent: countUrgent(matched),
      reasonCounts,
      followUpCounts,
      units: comparisonUnits(candidates),
      factories: chase.factories,
      chaseCounts: {
        all: chaseScope.filter((item) => chaseEligibility(item, read) !== null).length,
        filtered: chase.ids.size,
      },
      internalNoteCount: internalNotes.filter(isInternalNote).length,
      chaseItemIds: shown.filter((item) => chase.ids.has(item.id)).map((item) => item.id),
      ...(calendar === undefined ? {} : { calendar: withScheduledDays({ calendar, scheduledForCalendar, read, timeZone }) }),
      ...extras,
    },
  };
}

function withScheduledDays({ calendar, scheduledForCalendar, read, timeZone }: {
  readonly calendar: NonNullable<TodayPaging['calendar']>;
  readonly scheduledForCalendar: readonly Projected[] | undefined;
  readonly read: TodayRead;
  readonly timeZone: string;
}) {
  if (scheduledForCalendar === undefined) return calendar;
  const scheduled = calendarOf({ candidates: scheduledForCalendar, date: calendar.date, asOf: read.asOf, timeZone });
  return { ...calendar, scheduledDays: scheduled.view.days.filter(({ date }) => date > read.asOf) };
}

function pageScope({ read, input, timeZone }: { readonly read: TodayRead; readonly input: TodayPageQuery; readonly timeZone: string }) {
  const { inbox } = input;
  if (inbox === undefined) {
    return { items: read.projected, chaseScope: read.projected, extras: {}, memos: () => readArrivals(read), scheduledForCalendar: undefined, internalNotes: read.projected,
      inboxFollowUpCounts: undefined };
  }
  const arrivals = readArrivals(read);
  const inboxes = readInboxes({ read, inbox, work: input.work, memos: arrivals });
  const { today, scheduled, unassigned } = inboxes.rows;
  const extras: Pick<TodayPaging, 'inboxCounts' | 'unassignedReviewCount' | 'pendingCount' | 'arrivalCount' | 'focusInbox' | 'focusDay' | 'focusWork'> = {
    inboxCounts: { today: today.length, scheduled: scheduled.length, unassigned: unassigned.length + read.catalog.summarizedUnassigned }, arrivalCount: arrivals.length,
    unassignedReviewCount: unassigned.filter((item) => item.subject === 'review').length,
    ...(read.pending === undefined ? {} : { pendingCount: read.pending.length }),
    ...inboxFocus({ current: inbox, rows: inboxes.rows, projected: read.projected, actorId: read.actor.id,
      focusId: input.focusId, asOf: read.asOf, timeZone }),
  };
  return {
    items: inboxes.items, chaseScope: inbox === 'today' ? today : [], internalNotes: inboxes.rows[inbox], extras,
    scheduledForCalendar: inbox === 'today' && input.calendarFollowUps === true ? scheduled : undefined,
    inboxFollowUpCounts: { due: today.filter((item) => item.reasons.includes('follow_up_due')).length, scheduled: scheduled.length },
    memos: (shown: readonly Projected[]) => inbox === 'scheduled' ? [] : shown.flatMap((item) => {
      const memo = inboxes.arrivals.get(item.id);
      return memo === undefined ? [] : [memo];
    }),
  };
}

function matchPage({ items, input, read, timeZone }: {
  readonly items: readonly Projected[];
  readonly input: TodayChaseQuery;
  readonly read: TodayRead;
  readonly timeZone: string;
}) {
  const { inbox, reasons, work } = input;
  const workItems = matchWork({ items, work, read });
  const sorted = selectItems(workItems, input);
  const candidates = matchReasons(workItems, reasons);
  const matching = sorted === workItems ? candidates : matchReasons(sorted, reasons);
  if (inbox === undefined || input.calendar === undefined) {
    return { candidates, matched: matching, reasonScope: sorted, calendar: undefined };
  }
  const date = input.calendar === 'today' ? read.asOf : input.calendar;
  const calendar = calendarOf({ candidates: matching, date, asOf: read.asOf, timeZone });
  const reasonScope = reasons === undefined ? calendar.matched
    : sorted.filter((item) => actionDay({ item, asOf: read.asOf, timeZone }) === date);
  return { candidates, matched: calendar.matched, reasonScope, calendar: calendar.view };
}

async function personalPage({ read, input, timeZone }: { readonly read: TodayRead; readonly input: PersonalTodayQuery; readonly timeZone: string }): Promise<PersonalTodayResponse> {
  const owned = read.projected.filter((item) => item.ownerUserId === read.actor.id && item.subject === 'batch' && item.reasons.includes('overdue'));
  const scheduled = owned.filter(isScheduled).length;
  const candidates = input.scope === 'all' ? owned : owned.filter((item) => isScheduled(item) === (input.scope === 'scheduled'));
  const date = input.calendar === 'today' ? read.asOf : input.calendar;
  const calendar = date === undefined ? undefined : calendarOf({ candidates, date, asOf: read.asOf, timeZone });
  const matched = calendar?.matched ?? candidates;
  const page = locatePage({ matched, number: input.page, size: input.pageSize, focusId: input.focusId });
  const start = (page - 1) * input.pageSize;
  return {
    asOf: read.asOf, counts: { pending: owned.length - scheduled, scheduled }, page, pageSize: input.pageSize, total: matched.length,
    items: await itemViews({ read, shown: matched.slice(start, start + input.pageSize) }),
    ...(calendar === undefined ? {} : { calendar: calendar.view }),
  };
}

function locatePage({ matched, number, size, focusId }: {
  readonly matched: readonly Projected[];
  readonly number: number;
  readonly size: number;
  readonly focusId: string | undefined;
}): number {
  const index = focusId === undefined ? -1 : matched.findIndex((item) => item.id === focusId);
  return index < 0 ? Math.min(number, Math.max(1, Math.ceil(matched.length / size))) : Math.floor(index / size) + 1;
}

function matchWork({ items, work, read }: { readonly items: readonly Projected[]; readonly work: TodayPageQuery['work']; readonly read: TodayRead }): readonly Projected[] {
  if (work === 'factory_chase') return items.filter((item) => chaseEligibility(item, read) !== null);
  if (work === 'internal_note') return items.filter(isInternalNote);
  if (work === 'all_unshipped') return items.filter((item) => isUnscheduledUnshipped(item, read.actor.id));
  return items;
}

function isInternalNote(item: Projected): boolean {
  return item.subject === 'batch' && item.waitingOn.kind === 'internal' && item.reasons.includes('note_missing');
}

function comparisonUnits(items: readonly Projected[]): string[] {
  return [...new Set(items.flatMap((item) => item.remaining?.unit == null ? [] : [item.remaining.unit]))].sort();
}

type ChaseInput = { readonly items: readonly Projected[]; readonly read: TodayRead };

function chaseRows({ items, read, factoryId }: ChaseInput & { readonly factoryId: string | undefined }): TodayChaseRow[] {
  return items.flatMap((item) => {
    const eligible = chaseEligibility(item, read);
    if (eligible === null || (factoryId !== undefined && eligible.factory.id !== factoryId)) return [];
    return [toChaseRow({ item, eligible, line: lookup(item.refs.orderLineId, read.lines), batch: lookup(item.refs.batchId, read.batches) })];
  });
}

type ChaseEligibility = Pick<TodayChaseRow, 'factory' | 'unshippedQty' | 'unit'>;

function toChaseRow({ item, eligible, line, batch }: {
  readonly item: Projected;
  readonly eligible: ChaseEligibility;
  readonly line: TodoLineView | null;
  readonly batch: TodoBatchView | null;
}): TodayChaseRow {
  return {
    ...eligible,
    id: item.id, reasons: knownReasons(item.reasons), dueDate: item.dueDate, overdueDays: item.overdueDays,
    poRaw: line?.poRaw ?? null, nameRaw: line?.nameRaw ?? null,
    ...(batch === null ? {} : { batchSeq: batch.seq }),
  };
}

function chaseSummary({ items, read }: ChaseInput): { readonly factories: TodayPaging['factories']; readonly ids: ReadonlySet<string> } {
  const factories = new Map<string, TodayFactory & { readonly count: number }>();
  const ids = new Set<string>();
  for (const item of items) {
    const eligible = chaseEligibility(item, read);
    if (eligible === null) continue;
    ids.add(item.id);
    const { factory } = eligible;
    const total = factories.get(factory.id)?.count;
    factories.set(factory.id, { ...factory, count: total === undefined ? 1 : total + 1 });
  }
  return { ids, factories: [...factories.values()].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN') || left.id.localeCompare(right.id)) };
}

function chaseEligibility(item: Projected, read: TodayRead): ChaseEligibility | null {
  const { remaining, waitingOn, ownerUserId } = item;
  if (remaining === undefined) return null;
  const qty = remaining.unshippedQty;
  if (qty === null || qty <= 0 || ownerUserId !== read.actor.id || waitingOn.kind !== 'supplier' || waitingOn.partyId === null) return null;
  const name = read.names.get(waitingOn.partyId)?.trim();
  if (!name) return null;
  return { factory: { id: waitingOn.partyId, name }, unshippedQty: qty, unit: remaining.unit };
}

function countFollowUps(items: readonly Projected[], existing: TodayResponse['counts'] | undefined) {
  if (existing !== undefined) return { due: existing.follow_up_due, scheduled: existing.follow_up_scheduled };
  let due = 0;
  let scheduled = 0;
  for (const { reasons } of items) {
    for (const reason of reasons) {
      if (reason === 'follow_up_due') due += 1;
      if (reason === 'follow_up_scheduled') scheduled += 1;
    }
  }
  return { due, scheduled };
}

function countsOf(items: readonly Projected[]): Record<TodoReason, number> {
  const counts = emptyTodoCounts();
  for (const { reasons } of items) {
    for (const reason of reasons) {
      if (isKnownReason(reason)) counts[reason] += 1;
    }
  }
  return counts;
}

function emptyTodoCounts(): Record<TodoReason, number> {
  return {
    overdue: 0,
    demand_before_confirmed: 0,
    due_today: 0,
    missing_date: 0,
    shipped_not_received: 0,
    note_missing: 0,
    upcoming: 0,
    unshipped: 0,
    fulfillment_review: 0,
    follow_up_due: 0,
    follow_up_scheduled: 0,
    exception_open: 0,
    review_pending: 0,
    import_pending: 0,
    unassigned: 0,
  };
}
