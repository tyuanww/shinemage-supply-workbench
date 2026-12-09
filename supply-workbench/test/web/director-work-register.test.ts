import { expect, it } from 'vitest';
import { addDays, localDate } from '../../packages/domain/src/index.js';
import { inView, ownerLoads, workRows } from '../../apps/web/src/pages/director-home/work-register.js';
import { homeOrderBack, homeProjectsAddress, homeRiskBackAddress, homeWorkParams, initialHomeWork, readHomeWork } from '../../apps/web/src/pages/director-home/home-location.js';
import { brandIndex, hasUnassignedWork } from '../../apps/web/src/pages/director-home/project-register.js';
import { sampleRow } from './party-preview-fixture.js';

it('同一订单的多项风险只占一件，按员工 ID 归属，未分配单列', () => {
  const today = localDate('2026-11-25');
  const base = sampleRow({});
  const rows = workRows([
    { ...base, buyer: { id: 'buyer-a', name: '同名员工' }, openExceptionCount: 2,
      nextDue: { batchId: 'batch-a', dateBuyerConfirmed: addDays(today, -1), dateFactoryRequired: addDays(today, -2), overdueDays: 1 } },
    { ...base, id: 'line-2', buyer: { id: 'buyer-b', name: '同名员工' },
      nextDue: { batchId: 'batch-b', dateBuyerConfirmed: addDays(today, 7), dateFactoryRequired: null, overdueDays: null } },
    { ...base, id: 'line-3', stage: 'awaiting_date' },
  ], today);
  expect(rows.filter((row) => inView(row, 'risk')).map(({ signals }) => signals)).toEqual([['overdue', 'late', 'exception']]);
  expect(rows.filter((row) => inView(row, 'watch'))).toHaveLength(2);
  expect(ownerLoads(rows)).toEqual([
    { id: 'buyer-a', name: '同名员工', total: 1, watch: 1, risk: 1 },
    { id: 'unassigned', name: '待分配', total: 1, watch: 1, risk: 0 },
    { id: 'buyer-b', name: '同名员工', total: 1, watch: 0, risk: 0 },
  ]);
});

it('首页风险回址完整保留店铺、表格条件和抽屉，且只能回本站首页', () => {
  const params = new URLSearchParams({
    store: 'dafuyan', view: 'risk', owner: 'buyer-a', signal: 'late', q: '瓶盖 / 成品', sort: 'date', order: 'descend', page: '2', drawer: 'risk',
  });
  const restored = readHomeWork(params);
  expect(restored).toEqual({
    scope: 'brand:达肤妍', filter: { view: 'risk', owner: 'buyer-a', signal: 'late', search: '瓶盖 / 成品' },
    sort: { column: 'date', order: 'descend' }, page: 2, isSearchOpen: true, drawer: { kind: 'risk' },
  });
  expect(homeWorkParams(restored).toString()).toBe(params.toString());
  expect(homeRiskBackAddress('https://example.test/')).toBeNull();
  expect(homeRiskBackAddress(params + '&return=https%3A%2F%2Fexample.test')).toBe('/home?' + params);
});

it('同页风险回址保留当前筛选并定位批次，只接受下钻支持的店铺', () => {
  const query = 'store=dafuyan&view=risk&owner=buyer-a&signal=late&sort=date&order=ascend&page=2';
  expect(homeRiskBackAddress(query + '&return=https%3A%2F%2Fexample.test')).toBe('/home?' + query);
  expect(homeOrderBack({ search: query, targetId: 'line-2', batchId: 'batch-3' })).toEqual({
    detailPath: '/home?' + query, sourceLink: JSON.stringify(['home-risk', 'line-2', 'batch-3']),
  });
  expect(homeRiskBackAddress(query + '&drawer=order&previewLine=line-2')).toBeNull();
  expect(homeRiskBackAddress('store=unassigned&view=risk')).toBeNull();
  expect(homeRiskBackAddress('store=dafuyan&signal=late')).toBeNull();
});

it('未分店铺只查看进行中事项，包含已确认无归属和无归属记录的可见订单', () => {
  const memberships = brandIndex([
    { lineId: 'visible', brand: '达肤妍' }, { lineId: 'unlisted', brand: null }, { lineId: 'raw-unassigned', brand: null },
  ]);
  const rows = (ids: string[]) => ids.map((id) => ({ line: { id } }));
  expect(hasUnassignedWork(rows(['visible']), memberships)).toBe(false);
  expect(hasUnassignedWork(rows(['visible', 'raw-unassigned']), memberships)).toBe(true);
  expect(hasUnassignedWork(rows(['missing-membership']), memberships)).toBe(true);
  expect(hasUnassignedWork([], memberships)).toBe(false);
});

it('首页刷新清除首页工作状态，保留未使用的查询字段', () => {
  const params = new URLSearchParams('store=dafuyan&view=risk&owner=buyer-a&signal=late&q=PO&search=open&sort=date&order=ascend&page=2&drawer=order&previewLine=line-1&from=acceptance');
  expect(homeWorkParams(initialHomeWork, params).toString()).toBe('from=acceptance');
  expect(readHomeWork(new URLSearchParams('from=acceptance'))).toEqual(initialHomeWork);
});

it('旧首页条件默认查看需要关注，新进行中事项链接可完整往返', () => {
  const filters = { store: 'dafuyan', owner: 'buyer-a', q: '瓶盖', page: '2' };
  const legacy = readHomeWork(new URLSearchParams(filters));
  expect(legacy).toMatchObject({
    scope: 'brand:达肤妍', filter: { view: 'watch', owner: 'buyer-a', search: '瓶盖' }, page: 2, isSearchOpen: true,
  });
  expect(Object.fromEntries(homeWorkParams(legacy))).toEqual({ ...filters, view: 'watch' });
  const ongoing = readHomeWork(new URLSearchParams({ ...filters, view: 'all' }));
  const encoded = homeWorkParams(ongoing);
  expect(Object.fromEntries(encoded)).toEqual({ ...filters, view: 'all' });
  expect(readHomeWork(encoded)).toEqual(ongoing);
});

it('订单预览回址保留首页查询和预览订单，并与交期风险回址区分', () => {
  const params = new URLSearchParams('store=dafuyan&q=PO&drawer=order&previewLine=line-1');
  const location = readHomeWork(params);
  expect(location.drawer).toEqual({ kind: 'order', lineId: 'line-1' });
  expect(location.filter.view).toBe('watch');
  const address = 'store=dafuyan&view=watch&q=PO&drawer=order&previewLine=line-1';
  expect(homeWorkParams(location).toString()).toBe(address);
  expect(homeRiskBackAddress(params.toString())).toBeNull();
  expect(homeOrderBack({ search: params.toString(), targetId: 'parent-1', batchId: null })).toEqual({
    detailPath: '/home?' + address, sourceLink: JSON.stringify(['home-preview', 'line-1', 'parent-1']),
  });
  expect(homeOrderBack({ search: 'drawer=order', targetId: 'parent-1', batchId: null })).toBeNull();
});

it('查看全部按既有新品开发页签承接店铺，保留排期表内的新增品牌', () => {
  expect(homeProjectsAddress('all')).toBe('/progress/development?developmentSource=home');
  expect(homeProjectsAddress('brand:达肤妍')).toBe('/progress/development?developmentSource=home&store=dafuyan');
  const address = new URL(homeProjectsAddress('brand:合成店铺'), 'https://example.test');
  expect(address.pathname).toBe('/progress/development');
  expect(address.searchParams.get('homeStore')).toBe('brand:合成店铺');
});
