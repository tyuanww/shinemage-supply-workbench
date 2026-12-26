import { compareDates, type LocalDate } from '@sw/domain';
import type { Actor } from '../../shared/actor.js';
import type { ArrivalMemo, TodoBatchView, TodayCatalog, TodayQuery, TodoLineView } from '../views.js';

type ArrivalInput = {
  readonly sources: TodayCatalog['sources'];
  readonly batches: ReadonlyMap<string, TodoBatchView>;
  readonly actor: Actor;
  readonly scope: TodayQuery['scope'];
  readonly today: LocalDate;
  readonly lines: ReadonlyMap<string, TodoLineView>;
  readonly names: ReadonlyMap<string, string>;
};

export function arrivalMemos(input: ArrivalInput): ArrivalMemo[] {
  return input.sources.flatMap((source) => {
    if (input.scope === 'mine' && source.ownerUserId !== null && source.ownerUserId !== input.actor.id) return [];
    if (source.status === 'closed' || source.status === 'cancelled') return [];
    return memoOf(source, input);
  }).sort(byDate);
}

function memoOf(source: TodayCatalog['sources'][number], input: ArrivalInput): ArrivalMemo[] {
  const { inTransitQty, receivedQty, unit } = source.fulfillment;
  if (inTransitQty === null || inTransitQty <= 0 || receivedQty === null || unit === null) return [];
  const line = input.lines.get(source.orderLineId);
  if (line === undefined) return [];
  const batchSeq = input.batches.get(source.id)?.seq ?? null;
  const warehouse = input.names.get(source.receiverPartyId) ?? null;
  const confirmedDate = source.dateBuyerConfirmed;
  return [{ batchId: source.id, batchSeq, line, warehouse, confirmedDate, status: statusOf(confirmedDate, input.today), inTransitQty, receivedQty, unit }];
}

function statusOf(date: LocalDate | null, today: LocalDate): ArrivalMemo['status'] {
  if (date === today) return 'due_today';
  if (date !== null && compareDates(date, today) < 0) return 'overdue';
  return 'in_transit';
}

function byDate(left: ArrivalMemo, right: ArrivalMemo): number {
  if (left.confirmedDate === right.confirmedDate) {
    return left.line.id.localeCompare(right.line.id) || left.batchId.localeCompare(right.batchId);
  }
  if (left.confirmedDate === null) return 1;
  if (right.confirmedDate === null) return -1;
  return compareDates(left.confirmedDate, right.confirmedDate);
}
