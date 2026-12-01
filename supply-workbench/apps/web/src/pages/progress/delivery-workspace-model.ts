import { LocalDateSchema, type OrderLineRow } from '@sw/contracts';
import { addDays, weekStart, type LocalDate } from '@sw/domain';
import type { ProgressRow } from '../../features/progress/index.js';
import type { StoreBatchFacts } from './progress-batch-facts.js';
import type { ProgressData } from './progress-load.js';

export type DeliveryPeriod = { readonly from: LocalDate; readonly to: LocalDate; readonly today: LocalDate; readonly isCurrent: boolean };
export type DeliveryView = 'expected' | 'required' | 'review' | 'late';
export type DeliveryOrder = {
  readonly row: ProgressRow;
  readonly line: OrderLineRow;
  readonly quantities: StoreBatchFacts | undefined;
  readonly views: readonly DeliveryView[];
  readonly requiredBatches: readonly {
    readonly batchId: string;
    readonly seq: number | null;
    readonly dateFactoryRequired: LocalDate;
  }[];
  readonly isCompletionUnverified: boolean;
};

export const DELIVERY_VIEWS: readonly DeliveryView[] = ['expected', 'required', 'review', 'late'];

export function readDeliveryWeek(value: string | null): LocalDate | null {
  const date = LocalDateSchema.safeParse(value).data;
  return date === undefined || date < '0002-01-01' || date > '9998-12-31' ? null : weekStart(date);
}

export function deliveryPeriod(value: string | null, today: LocalDate): DeliveryPeriod {
  const current = weekStart(today);
  const from = readDeliveryWeek(value) ?? current;
  return { from, to: addDays(from, 6), today, isCurrent: from === current };
}

export function deliveryOrders({ data, rows, period }: {
  readonly data: Pick<ProgressData, 'lines' | 'batchFacts'>;
  readonly rows: readonly ProgressRow[];
  readonly period: DeliveryPeriod;
}): readonly DeliveryOrder[] {
  return rows.flatMap((row) => {
    const line = data.lines.get(row.lineId);
    if (line === undefined) return [];
    const quantities = data.batchFacts.get(row.lineId);
    return [deliveryOrder({ row, line, quantities, period })];
  });
}

function deliveryOrder({ row, line, quantities, period }: Omit<DeliveryOrder, 'views' | 'requiredBatches' | 'isCompletionUnverified'> & {
  readonly period: DeliveryPeriod;
}): DeliveryOrder {
  const { dateBuyerConfirmed: confirmed, dateFactoryRequired: required } = line.nextDue ?? missingDates;
  const requiredBatches = pendingRequirements(line).filter(({ dateFactoryRequired }) => inPeriod(dateFactoryRequired, period));
  const isCompletionUnverified = isPastRequiredWithoutProof({ required, today: period.today, quantities });
  const views: DeliveryView[] = [];
  if (inPeriod(confirmed, period)) views.push('expected');
  if (requiredBatches.length > 0) views.push('required');
  if (confirmed === null || isCompletionUnverified || isStoreUnverified(line)) views.push('review');
  if (isAfterRequiredDate({ confirmed, required })) views.push('late');
  return { row, line, quantities, views, requiredBatches, isCompletionUnverified };
}

const missingDates = { dateBuyerConfirmed: null, dateFactoryRequired: null };

function pendingRequirements({ deliveryRequirements, nextDue }: OrderLineRow): DeliveryOrder['requiredBatches'] {
  if (deliveryRequirements !== undefined) return deliveryRequirements;
  if (nextDue === null || nextDue.dateBuyerConfirmed !== null || nextDue.dateFactoryRequired === null) return [];
  return [{ batchId: nextDue.batchId, seq: null, dateFactoryRequired: nextDue.dateFactoryRequired }];
}

function isStoreUnverified(line: OrderLineRow): boolean {
  const progress = line.storeProgress;
  return progress === undefined || (progress.store === 'unassigned' && progress.otherBrand === undefined);
}

function isAfterRequiredDate({ confirmed, required }: { readonly confirmed: LocalDate | null; readonly required: LocalDate | null }): boolean {
  return confirmed !== null && required !== null && confirmed > required;
}

function inPeriod(date: LocalDate | null, { from, to }: DeliveryPeriod): boolean {
  return date !== null && date >= from && date <= to;
}

function isPastRequiredWithoutProof({ required, today, quantities }: {
  readonly required: LocalDate | null;
  readonly today: LocalDate;
  readonly quantities: StoreBatchFacts | undefined;
}): boolean {
  return required !== null && required < today && quantities?.receivedQty == null;
}
