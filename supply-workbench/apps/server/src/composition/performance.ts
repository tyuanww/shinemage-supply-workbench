import { makeGetBuyerDrill, makeGetBuyerLoad, makeGetStuckBatches, makeGetSupplierPerformance } from '@sw/application';
import type { LocalDate } from '@sw/domain';
import { bottleneckSummary, performanceQueries, readUnassignedBuyerExceptions, type AppDatabase } from '@sw/persistence';
import { systemClock } from '../system/clock.js';
import type { PerformanceApi } from '../http/performance/routes.js';

type Clock = { now(): string; today(): LocalDate };

export function composePerformance(input: { readonly db: AppDatabase; readonly timeZone: string; readonly clock?: Clock }): PerformanceApi {
  const clock = input.clock ?? systemClock(input.timeZone);
  const performance = performanceQueries({ db: input.db, clock, timeZone: input.timeZone });
  return {
    getStuck: makeGetStuckBatches({ performance }),
    getSuppliers: makeGetSupplierPerformance({ performance }),
    getBuyers: makeGetBuyerLoad({ performance }),
    getBuyerDrill: makeGetBuyerDrill({
      performance, clock, readUnassignedExceptions: () => readUnassignedBuyerExceptions(input.db),
    }),
    getBottlenecks: async () => bottleneckSummary(input.db, clock.today()),
  };
}
