import type { ProcurementStore } from '@sw/contracts';
import type { LocalDate } from '@sw/domain';
import type { RefCallback } from 'react';
import { createPath, Link, useLocation } from 'react-router';
import { homeDeliveryRiskAddress } from '../../features/follow-up/index.js';
import { HOME_RISK_INBOX_FOCUS, riskInboxAddress } from '../../features/today/index.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { homeAddress, HOME_RISK_GROUP_FOCUS, HOME_RETURN_PARAM, homeRiskLineFocus, homeRiskStore, homeWorkParams, type HomeWorkLocation } from './home-location.js';
import { productName, type WorkRow } from './work-register.js';

export type RiskSource = { readonly store: ProcurementStore; readonly search: URLSearchParams };

export function useRiskInboxLink({ location, trigger, isReady }: {
  readonly location: HomeWorkLocation;
  readonly trigger: RefCallback<HTMLElement>;
  readonly isReady: boolean;
}) {
  const sourcePath = createPath(useLocation());
  const store = location.scope === 'unassigned' ? 'unassigned' : homeRiskStore(location.scope);
  const source = useDetailFocusLink(sourcePath, HOME_RISK_INBOX_FOCUS);
  useDetailReturnFocus(isReady, { sourcePath, matchesSourceLink: (key) => key === HOME_RISK_INBOX_FOCUS });
  if (store === null) return undefined;
  return { ...source, to: riskInboxAddress({ store, page: 1, home: homeWorkParams(location).toString() }), trigger };
}

export function orderIdentity(row: WorkRow) {
  const { line } = row;
  const name = productName(row);
  const po = line.po.poRaw || '无单号';
  const code = line.itemCodeRaw ?? line.barcodeRaw;
  const kind = line.lane === 'finished' ? '成品' : '物料';
  return {
    name, po, identity: [po, name, code === name ? null : code].filter(Boolean).join(' · '),
    subtitle: [kind, po, code === name ? null : code].filter(Boolean).join(' · '),
  };
}

export function RiskOrderLink({ source, row, batchId }: {
  readonly source: RiskSource; readonly row: WorkRow; readonly batchId: string | null;
}) {
  const lineId = row.line.id;
  const { identity, po } = orderIdentity(row);
  const href = new URLSearchParams({ store: source.store, [HOME_RETURN_PARAM]: source.search.toString() });
  if (batchId !== null) href.set('focusBatch', batchId);
  const link = useDetailFocusLink(homeAddress(source.search), homeRiskLineFocus(lineId, batchId));
  return <Link to={`/lines/${encodeURIComponent(lineId)}?${href}`} {...link}
    className="director-risk-link"
    aria-label={batchId === null ? `查看订单 ${identity}` : `查看下一要货批次 · ${identity}`}>
    {batchId === null ? `查看订单 ${po}` : '查看下一要货批次'}
  </Link>;
}

export function RiskGroupLink({ source, rows, today }: { readonly source: RiskSource; readonly rows: readonly WorkRow[]; readonly today: LocalDate }) {
  const target = homeDeliveryRiskAddress({ store: source.store, date: today, ids: rows.map(({ line }) => line.id),
    returnQuery: new URLSearchParams({ [HOME_RETURN_PARAM]: source.search.toString() }) });
  const link = useDetailFocusLink(homeAddress(source.search), HOME_RISK_GROUP_FOCUS);
  return <Link to={target} {...link} className="director-risk-link">查看这组订单</Link>;
}
