import { StuckDashboardSchema, type StuckDashboard } from '@sw/contracts';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { appendStuckFilters, type DashboardQuery } from './model/query.js';

export type LoadStuckInput = Pick<DashboardQuery, 'from' | 'to' | 'lane' | 'stage' | 'bucket' | 'cause' | 'card' | 'supplierPartyId' | 'page'>;

export function loadStuck(input: LoadStuckInput, signal?: AbortSignal): Promise<StuckDashboard> {
  const params = new URLSearchParams({ from: input.from, to: input.to });
  if (input.lane !== 'all') params.set('lane', input.lane);
  appendStuckFilters(params, input);
  return apiGetWithSignal({ path: `/api/v1/dashboard/stuck?${params}`, schema: StuckDashboardSchema, ...(signal === undefined ? {} : { signal }) });
}
