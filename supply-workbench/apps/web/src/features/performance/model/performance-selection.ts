import { parseLocalDate, type LocalDate } from '@sw/domain';
import type { DashboardLane } from './query.js';

export const PERFORMANCE_LANE_LABEL: Record<DashboardLane, string> = { all: '全部线别', finished: '成品', material: '物料' };
export const PERFORMANCE_DETAIL_PAGE_PARAM = 'detailPage';

type SupplierDetail = { readonly kind: 'period' } | { readonly kind: 'week'; readonly start: LocalDate };
type SupplierSelection = { readonly partyId: string; readonly detail: SupplierDetail | null };
type BuyerSelection = { readonly kind: 'overdue'; readonly buyerId: string } | { readonly kind: 'unassigned-exceptions' };

export function readSupplierSelection(params: URLSearchParams): SupplierSelection | null {
  const partyId = params.get('supplier');
  if (partyId === null || partyId === '') return null;
  const value = params.get('supplierSample');
  if (value === 'period') return { partyId, detail: { kind: 'period' } };
  const week = value === null ? null : parseLocalDate(value);
  return { partyId, detail: week?.ok === true ? { kind: 'week', start: week.value } : null };
}

export function supplierSelectionParams(params: URLSearchParams, selection: SupplierSelection): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(PERFORMANCE_DETAIL_PAGE_PARAM);
  next.set('supplier', selection.partyId);
  if (selection.detail === null) next.delete('supplierSample');
  else next.set('supplierSample', selection.detail.kind === 'period' ? 'period' : selection.detail.start);
  return next;
}

export function readBuyerSelection(params: URLSearchParams): BuyerSelection | null {
  const buyerId = params.get('buyerOverdue');
  if (buyerId) return { kind: 'overdue', buyerId };
  return params.get('buyerUnassigned') === '1' ? { kind: 'unassigned-exceptions' } : null;
}

export function buyerSelectionParams(params: URLSearchParams, selection: BuyerSelection | null): URLSearchParams {
  const next = new URLSearchParams(params);
  next.delete(PERFORMANCE_DETAIL_PAGE_PARAM);
  next.delete('buyerOverdue');
  next.delete('buyerUnassigned');
  if (selection?.kind === 'overdue') next.set('buyerOverdue', selection.buyerId);
  if (selection?.kind === 'unassigned-exceptions') next.set('buyerUnassigned', '1');
  return next;
}
