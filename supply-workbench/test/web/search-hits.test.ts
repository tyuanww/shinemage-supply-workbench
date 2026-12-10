import { expect, it } from 'vitest';
import { searchGroups } from '../../apps/web/src/features/search/hits.js';

it('精确条码优先，订单与产品副行区分同名记录', () => {
  const groups = searchGroups({
    lines: [{ kind: 'line', id: 'line-1', poRaw: 'PO1', nameRaw: '面膜6975款', barcodeRaw: null, itemCodeRaw: 'M01' }],
    products: [{ kind: 'product', id: 'product-1', skuName: '面膜', barcodeRaw: '6975', filingName: null }],
    parties: [],
  }, '6975');
  expect(groups.map((group) => group.key)).toEqual(['products', 'lines']);
  expect(groups[0]?.items[0]).toMatchObject({ label: '面膜', description: '6975', to: '/products/product-1' });
  expect(groups[1]?.items[0]).toMatchObject({ label: '面膜6975款', description: 'PO1 · M01', to: '/lines/line-1' });
});

it('同一单位的两种身份按各自的订单范围跳转，展示命中别名', () => {
  const groups = searchGroups({ lines: [], products: [], parties: [{
    kind: 'party', id: 'a/b', displayName: '合成供应', matchedAlias: '甲厂', isSupplier: true, isFactory: true,
  }] }, '甲厂');
  expect(groups[0]?.items[0]).toMatchObject({ description: '供应商 · 代工厂 · 别名 甲厂', to: '/parties/a%2Fb',
    actions: [{ to: '/lines?lane=all&supplierPartyId=a%2Fb' }, { to: '/lines?lane=all&factoryPartyId=a%2Fb' }] });
});
