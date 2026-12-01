import { DeliveryRiskQuerySchema, type DeliveryRiskReason, type ProcurementStore } from '@sw/contracts';

import { detailReturnState } from '../../shared/hooks/detail-return-focus.js';

const riskView = 'risk';
export const TODAY_RISK_RETURN = 'backToTodayRisk';
export const TODAY_RISK_HOME = 'backToHomeRisk';
export const HOME_RISK_INBOX_FOCUS = 'home-risk:inbox';

export type RiskInboxLocation = {
  readonly store: ProcurementStore;
  readonly page: number;
  readonly reason?: DeliveryRiskReason | undefined;
  readonly home?: string | undefined;
};

export function readRiskInbox(params: URLSearchParams): RiskInboxLocation | null {
  if (params.get('view') !== riskView) return null;
  const query = DeliveryRiskQuerySchema.safeParse({
    store: params.get('store') ?? undefined,
    page: params.get('page') ?? undefined,
    reason: params.get('reason') ?? undefined,
  });
  return query.success ? { ...query.data, home: params.get(TODAY_RISK_HOME) ?? undefined } : null;
}

export function riskInboxParams({ store, reason, page }: RiskInboxLocation): URLSearchParams {
  const params = new URLSearchParams({ store });
  if (reason !== undefined) params.set('reason', reason);
  if (page !== 1) params.set('page', String(page));
  return params;
}

export function riskInboxAddress(location: RiskInboxLocation): string {
  const params = new URLSearchParams({ view: riskView });
  for (const [key, value] of riskInboxParams(location)) params.set(key, value);
  if (location.home !== undefined) params.set(TODAY_RISK_HOME, location.home);
  return '/today?' + params;
}

export function riskInboxBatchFocus(batchId: string) {
  return 'today-risk:' + batchId;
}

export function readTodayRiskBack({ search, batchId, state }: {
  readonly search: string | null; readonly batchId: string | null; readonly state: unknown;
}) {
  if (search === null || batchId === null) return null;
  const location = readRiskInbox(new URLSearchParams(search));
  if (location === null) return null;
  const to = riskInboxAddress(location);
  const origin = detailReturnState(state, { detailPath: to, sourceLink: riskInboxBatchFocus(batchId) });
  return { to, label: '返回交期风险待处理', ...(origin === undefined ? {} : { state: origin }) };
}
