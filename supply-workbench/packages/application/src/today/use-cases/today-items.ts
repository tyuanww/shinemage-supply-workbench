import { TODO_REASONS, type TodoReason } from '@sw/domain';
import type { TodayFollowUps } from '../../ports/today-read-model.js';
import type { TodoBatchView, TodoItemView, TodoLineView } from '../views.js';
import type { TodayRead } from './read-today.js';

type Projected = TodayRead['projected'][number];
const KNOWN_REASONS = new Set<string>(TODO_REASONS);

export async function itemViews({ read, shown, useOriginalReminders = false }: {
  readonly read: TodayRead;
  readonly shown: readonly Projected[];
  readonly useOriginalReminders?: boolean;
}): Promise<readonly TodoItemView[]> {
  const { lines, batches, names } = read;
  const reminderTargets = useOriginalReminders && shown.some((item) => item.nextFollowUpAt !== undefined)
    ? new Map(read.projected.map((item) => [item.id, item.reminderWaitingOn]))
    : undefined;
  const exceptions = shown.some((item) => item.refs.exceptionId !== undefined)
    ? new Map(read.catalog.exceptions.map((row) => [row.id, row]))
    : undefined;
  const batchIds = shown.flatMap(({ refs: { batchId } }) => batchId !== undefined && batches.has(batchId) ? [batchId] : []);
  const history = await read.loadFollowUps(batchIds);
  return shown.map((item) => toView({ item, lines, batches, names, exceptions, history,
    reminder: reminderTargets === undefined ? item.reminderWaitingOn : reminderTargets.get(item.id) }));
}

function toView(input: {
  readonly item: Projected;
  readonly lines: ReadonlyMap<string, TodoLineView>;
  readonly batches: ReadonlyMap<string, TodoBatchView>;
  readonly history: ReadonlyMap<string, TodayFollowUps>;
  readonly names: ReadonlyMap<string, string>;
  readonly reminder: Projected['reminderWaitingOn'];
  readonly exceptions: ReadonlyMap<string, NonNullable<TodoItemView['exception']>> | undefined;
}): TodoItemView {
  const exception = input.item.refs.exceptionId === undefined ? undefined : input.exceptions?.get(input.item.refs.exceptionId);
  const batch = lookup(input.item.refs.batchId, input.batches);
  const { nextFollowUpAt } = input.item;
  const { reminder, names } = input;
  return {
    id: input.item.id,
    subject: input.item.subject,
    reasons: knownReasons(input.item.reasons),
    severity: input.item.severity,
    ownerUserId: input.item.ownerUserId,
    waitingOn: input.item.waitingOn,
    dueDate: input.item.dueDate,
    overdueDays: input.item.overdueDays,
    refs: input.item.refs,
    line: lookup(input.item.refs.orderLineId, input.lines),
    batch: batch === null ? null : { ...batch, ...input.history.get(batch.id), ...(nextFollowUpAt === undefined ? {} : { nextFollowUpAt }) },
    waitingOnParty: partyOf(input.item.waitingOn.partyId, input.names),
    ...(nextFollowUpAt === undefined || reminder === undefined ? {} : {
      reminderTarget: { kind: reminder.kind, name: reminder.partyId === null ? null : names.get(reminder.partyId) ?? null },
    }),
    exception: exception === undefined ? null : { id: exception.id, type: exception.type, note: exception.note },
  };
}

function partyOf(id: string | null, names: ReadonlyMap<string, string>): TodoItemView['waitingOnParty'] {
  return id === null ? null : { id, displayName: names.get(id) ?? null, rawName: null };
}

export function lookup<T>(id: string | undefined, rows: ReadonlyMap<string, T>): T | null {
  if (id === undefined) return null;
  return rows.get(id) ?? null;
}

export function knownReasons(reasons: readonly string[]): TodoReason[] {
  return reasons.filter(isKnownReason);
}

export function isKnownReason(reason: string): reason is TodoReason {
  return KNOWN_REASONS.has(reason);
}
