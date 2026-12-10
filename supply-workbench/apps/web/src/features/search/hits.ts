import type { SearchHit, SearchResult } from '@sw/contracts';

export type SearchLink = { readonly label: string; readonly to: string };
export type RecordHit = SearchLink & {
  readonly description: string;
  readonly exact: boolean;
  readonly actions?: readonly SearchLink[];
};
export type RecordGroup = {
  readonly key: keyof SearchResult;
  readonly title: string;
  readonly items: readonly RecordHit[];
  readonly more?: SearchLink;
};

export function searchGroups(found: SearchResult, query: string): RecordGroup[] {
  const matches = (value: string | null | undefined) => value?.toLowerCase() === query.trim().toLowerCase();
  const lines = found.lines.map((line) => ({
    label: line.nameRaw || line.poRaw || line.itemCodeRaw || line.barcodeRaw || line.id,
    description: [line.poRaw, line.itemCodeRaw, line.barcodeRaw].filter(Boolean).join(' · '),
    to: '/lines/' + encodeURIComponent(line.id),
    exact: [line.poRaw, line.itemCodeRaw, line.barcodeRaw, line.nameRaw].some(matches),
  }));
  const products = found.products.map((product) => ({
    label: product.skuName,
    description: [product.barcodeRaw, product.filingName === product.skuName ? null : product.filingName].filter(Boolean).join(' · '),
    to: '/products/' + encodeURIComponent(product.id),
    exact: [product.skuName, product.barcodeRaw, product.filingName].some(matches),
  }));
  const parties = found.parties.map((party) => partyRecord(party, matches));
  const canContinueOrders = found.lines.length >= 5 && found.lines.some((line) =>
    [line.poRaw, line.nameRaw, line.itemCodeRaw, line.barcodeRaw].some((field) => field?.toLowerCase().includes(query.toLowerCase())));
  const groups: RecordGroup[] = [
    { key: 'lines', title: '采购订单行', items: lines, ...(canContinueOrders
      ? { more: { label: '在订单查询中查看更多', to: '/lines?lane=all&q=' + encodeURIComponent(query) } } : {}) },
    { key: 'products', title: '产品档案', items: products },
    { key: 'parties', title: '往来单位', items: parties },
  ];
  return groups.filter((group) => group.items.length > 0)
    .sort((a, b) => Number(b.items.some((hit) => hit.exact)) - Number(a.items.some((hit) => hit.exact)));
}

function partyRecord(party: Extract<SearchHit, { kind: 'party' }>, matches: (text: string | null | undefined) => boolean): RecordHit {
  const roles = [];
  const actions: SearchLink[] = [];
  const id = encodeURIComponent(party.id);
  if (party.isSupplier) {
    roles.push('供应商');
    actions.push({ label: '供应商订单', to: '/lines?lane=all&supplierPartyId=' + id });
  }
  if (party.isFactory) {
    roles.push('代工厂');
    actions.push({ label: '代工厂订单', to: '/lines?lane=all&factoryPartyId=' + id });
  }
  if (party.isOwnWarehouse) roles.push('自有仓');
  if (party.matchedAlias && party.matchedAlias !== party.displayName) roles.push('别名 ' + party.matchedAlias);
  return { label: party.displayName, description: roles.join(' · '), to: '/parties/' + id,
    exact: matches(party.displayName) || matches(party.matchedAlias), actions };
}
