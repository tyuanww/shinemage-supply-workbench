import {
  BATCH_STATUSES,
  addDays,
  currentlyOverdue,
  diffDays,
  dueBatches,
  isOpenBatch,
  businessDay,
  onTimeRate,
  stuckDistribution,
  type KpiInput,
  type LocalDate,
} from '@sw/domain';
import { byBatchId } from '../../shared/batch-order.js';
import type { PerformanceFacts } from '../../ports/performance-read-model.js';
import type { FreshnessSource } from '../../platform/index.js';
import { buyerLoadRows, supplierSummary } from '../../performance/index.js';
import type { WeekDelta, WeeklyReportData } from '../views.js';

const WEEK_DAYS = 7;
const WEEK_END_OFFSET = 6;
const NEXT_WEEK_OFFSET = 1;
const RISK_LIMIT = 20;

export type WeeklyAssemblyInput = {
  readonly weekStart: LocalDate;
  readonly facts: PerformanceFacts;
  readonly previous: WeeklyReportData | null;
  readonly sources: readonly FreshnessSource[];
};

export function assembleWeeklyReport(input: WeeklyAssemblyInput): WeeklyReportData {
  const week = { ...input.facts.kpi, from: input.weekStart, to: weekEnd(input.weekStart) };
  const facts = { ...input.facts, kpi: week };
  const suppliers = supplierSummary(facts);
  const overview = overviewOf(week, input);
  return {
    overview,
    risks: risksOf(week, input.facts.batchLabels),
    stuck: distributionOf(week),
    suppliers: suppliers.rows,
    supplierUnassigned: suppliers.unassigned,
    buyers: buyerLoadRows(facts),
    exceptions: { opened: overview.exceptionsOpened, closed: overview.exceptionsClosed },
    dueNextWeek: dueNext(week, input.facts.batchLabels),
    notes: { sources: input.sources, basedOnWorkbenchRecords: true },
  };
}

export function weekEnd(start: LocalDate): LocalDate {
  return addDays(start, WEEK_END_OFFSET);
}

export function previousWeek(start: LocalDate): LocalDate {
  return addDays(start, -WEEK_DAYS);
}

function overviewOf(input: KpiInput, { previous }: Pick<WeeklyAssemblyInput, 'previous'>): WeeklyReportData['overview'] {
  const due = dueBatches(input).numerator;
  const onTime = onTimeRate(input);
  const overdue = currentlyOverdue(input).numerator;
  const closed = closedInWeek(input);
  return {
    dueBatches: delta(due, previous?.overview.dueBatches.value ?? null),
    onTime: delta({ rate: onTime.value, n: onTime.n }, previous?.overview.onTime.value ?? null),
    overdue: delta(overdue, previous?.overview.overdue.value ?? null),
    exceptionsOpened: closed.opened,
    exceptionsClosed: closed.closed,
    missingDateRate: missingRate(input),
  };
}

function delta<T>(value: T, previous: T | null): WeekDelta<T> {
  return { value, previous };
}

function closedInWeek(input: KpiInput): { readonly opened: number; readonly closed: number } {
  return {
    opened: input.exceptions.filter((item) => inWeek(item.openedAt, input)).length,
    closed: input.exceptions.filter((item) => item.closedAt !== null && inWeek(item.closedAt, input)).length,
  };
}

function missingRate(input: KpiInput): number | null {
  const open = input.batches.filter((batch) => isOpenBatch(batch.status));
  if (open.length === 0) return null;
  return open.filter((batch) => batch.status === 'awaiting_date').length / open.length;
}

function inWeek(at: string, period: Pick<KpiInput, 'from' | 'to' | 'timeZone'>): boolean {
  const date = businessDay(at, period.timeZone);
  return period.from <= date && date <= period.to;
}

function risksOf(input: KpiInput, labels: PerformanceFacts['batchLabels']): WeeklyReportData['risks'] {
  return input.batches
    .flatMap((batch) => riskOf({ batch, today: input.today, labels }))
    .sort((left, right) => right.overdueDays - left.overdueDays || byBatchId(left, right))
    .slice(0, RISK_LIMIT);
}

function riskOf({ batch, today, labels }: { readonly batch: KpiInput['batches'][number]; readonly today: LocalDate; readonly labels: PerformanceFacts['batchLabels'] }) {
  if (!isOpenBatch(batch.status) || batch.dateBuyerConfirmed === null) return [];
  const overdueDays = diffDays(today, batch.dateBuyerConfirmed);
  if (overdueDays <= 0) return [];
  const label = labels[batch.id];
  if (label === undefined || label.orderLineId === null) return [];
  return [{ batchId: batch.id, orderLineId: label.orderLineId, overdueDays, nameRaw: label.nameRaw }];
}

function dueNext(input: KpiInput, labels: PerformanceFacts['batchLabels']): WeeklyReportData['dueNextWeek'] {
  const start = addDays(input.to, NEXT_WEEK_OFFSET);
  const end = addDays(start, WEEK_END_OFFSET);
  return input.batches.flatMap((batch) => {
    if (!isOpenBatch(batch.status) || batch.dateBuyerConfirmed === null) return [];
    if (diffDays(batch.dateBuyerConfirmed, start) < 0 || diffDays(end, batch.dateBuyerConfirmed) < 0) return [];
    return [{ batchId: batch.id, dueDate: batch.dateBuyerConfirmed, nameRaw: labels[batch.id]?.nameRaw ?? null }];
  }).sort((left, right) => left.dueDate.localeCompare(right.dueDate) || byBatchId(left, right));
}

function distributionOf(input: KpiInput): WeeklyReportData['stuck'] {
  const table = stuckDistribution(input);
  return BATCH_STATUSES.flatMap((stage) => {
    const row = table[stage];
    return row === undefined ? [] : [{ stage, buckets: bucketsOf(row) }];
  });
}

function bucketsOf(row: Record<string, number>): WeeklyReportData['stuck'][number]['buckets'] {
  return { '0-3': count(row, '0-3'), '4-7': count(row, '4-7'), '8-14': count(row, '8-14'), '15+': count(row, '15+') };
}

function count(row: Record<string, number>, key: string): number {
  const value = row[key];
  return value === undefined ? 0 : value;
}
