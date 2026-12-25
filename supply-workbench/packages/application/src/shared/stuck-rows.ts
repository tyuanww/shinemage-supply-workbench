import { BATCH_STATUSES, type stuckDistribution } from '@sw/domain';
import type { StuckDashboard } from '../performance/views.js';

export function stuckRows(table: ReturnType<typeof stuckDistribution>): StuckDashboard['distribution'] {
  return BATCH_STATUSES.flatMap((stage) => {
    const row = table[stage];
    if (row === undefined) return [];
    return [{ stage, buckets: {
      '0-3': count(row['0-3']),
      '4-7': count(row['4-7']),
      '8-14': count(row['8-14']),
      '15+': count(row['15+']),
    } }];
  });
}

function count(value: number | undefined): number {
  return value === undefined ? 0 : value;
}
