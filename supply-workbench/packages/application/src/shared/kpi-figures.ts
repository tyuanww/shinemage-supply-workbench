import {
  averageDelay,
  currentlyOverdue,
  dateChangeCount,
  dueBatches,
  noteReturnDays,
  onTimeRate,
  openExceptionCount,
  type KpiInput,
  type KpiMeasure,
} from '@sw/domain';

/** K1–K7。分子、分母、样本数都要在，平均天数也不收成一个裸数字。 */
export type KpiFigures = {
  readonly dueBatches: KpiFigure;
  readonly onTime: KpiFigure;
  readonly averageDelayDays: KpiFigure;
  readonly overdueNow: KpiFigure;
  readonly dateChanges: KpiFigure;
  readonly noteReturnDays: KpiFigure;
  readonly openExceptions: KpiFigure;
};

export type KpiFigure = {
  readonly numerator: number | null;
  readonly denominator: number | null;
  readonly n: number;
};

export function kpiFigures(input: KpiInput): KpiFigures {
  return {
    dueBatches: figure(dueBatches(input)),
    onTime: figure(onTimeRate(input)),
    averageDelayDays: figure(averageDelay(input)),
    overdueNow: figure(currentlyOverdue(input)),
    noteReturnDays: figure(noteReturnDays(input)),
    dateChanges: figure(dateChangeCount(input)),
    openExceptions: figure(openExceptionCount(input)),
  };
}

function figure(measure: KpiMeasure): KpiFigure {
  return { numerator: measure.numerator, denominator: measure.denominator, n: measure.n };
}
