// @vitest-environment happy-dom
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { OrderLineRow } from '../../packages/contracts/src/index.js';
import { localDate } from '../../packages/domain/src/index.js';
import { DirectorHomePage } from '../../apps/web/src/pages/director-home/DirectorHomePage.js';
import { emptyReads } from '../../apps/web/src/shared/api/reads.js';
import { act, button, click, element, fulfill, installFetch, installMatchMedia, memoryRouter, mount, resetDom, textOf, useHostSearch } from './party-preview-dom.js';
import { sampleRow } from './party-preview-fixture.js';
import { antdApp } from './today-workspace-fixture.js';

const requireWeb = createRequire(path.join(process.cwd(), 'apps/web/package.json'));
const lines = '/api/v1/lines?';
const brands = '/api/v1/dashboard/director/brands';
const schedule = '/api/v1/dashboard/director/schedule';
const metrics = '[role="group"][aria-label="事项概览"]';
const tracking = '[aria-label="事项跟踪明细"]';
const projects = '[aria-label="新品开发进度"]';
const purchaseName = '未归属订单 · 达肤妍';
const purchase: OrderLineRow = { ...sampleRow({}), nameRaw: purchaseName, buyer: { id: 'buyer-a', name: '采购甲' }, nextDue: {
  batchId: 'batch-a', dateBuyerConfirmed: localDate('2024-04-02'), dateFactoryRequired: localDate('2024-04-01'), overdueDays: 1,
} };
const page = { items: [purchase], page: { page: 1, pageSize: 200, total: 1 } };
const projectPlan = { brands: ['达肤妍'], projects: [] };

beforeEach(() => {
  emptyReads();
  installMatchMedia();
  installFetch();
});

afterEach(() => {
  resetDom();
  emptyReads();
});

it('首页只在订单、店铺归属和新品排期都返回后显示内容', async () => {
  const root = openHome('/home');
  try {
    expect(textOf('[role="status"]')).toContain('正在加载首页数据');
    expect(textOf('.procurement-cutoff')).toContain('2026-11-28');
    await act(async () => {
      fulfill({ urlPart: schedule, status: 200, body: projectPlan });
      fulfill({ urlPart: lines, status: 200, body: page });
    });
    expect(document.querySelector(`${metrics} button`)).toBeNull();
    expect(textOf(projects)).not.toContain('当前店铺没有新品排期记录');
    expect(textOf(tracking)).not.toContain(purchaseName);
    await act(async () => {
      fulfill({ urlPart: brands, status: 200, body: [] });
    });
    expect(textOf('[role="status"]')).not.toContain('正在加载首页数据');
    expect(textOf(metrics)).toMatch(/进行中事项\s*1件/u);
    expect(textOf(`${metrics} button[aria-pressed="true"]`)).toContain('进行中事项');
    expect(textOf(tracking)).toContain(purchaseName);
    expect(textOf(projects)).toContain('当前店铺没有新品排期记录');
  } finally {
    act(() => { root.unmount(); });
  }
});

it('归属请求错误单独提示并可重试，已有新品保持显示', async () => {
  const root = openHome('/home?store=dafuyan&view=risk');
  try {
    await act(async () => {
      fulfill({ urlPart: brands, status: 500, body: { error: { code: 'INTERNAL' } } });
      fulfill({ urlPart: schedule, status: 200, body: projectPlan });
      fulfill({ urlPart: lines, status: 200, body: page });
    });
    expect(textOf(projects)).toContain('当前店铺没有新品排期记录');
    expect(textOf(tracking)).toContain('采购店铺归属暂未读出');
    expect(document.querySelector(`${metrics} button`)).toBeNull();
    click(button('重试'));
    expect(textOf(projects)).toContain('当前店铺没有新品排期记录');
    expect(textOf(tracking)).not.toContain('当前店铺暂无已确认归属的进行中事项');
    await act(async () => {
      fulfill({ urlPart: brands, status: 200, body: [] });
    });
    expect(textOf(metrics)).toContain('进行中事项0件');
    expect(textOf(tracking)).toContain('当前店铺暂无已确认归属的进行中事项');
    expect(textOf(tracking)).toContain('未分店铺');
    expect(textOf(tracking)).not.toContain(purchaseName);
  } finally {
    act(() => { root.unmount(); });
  }
});

it('归属重试期间切换店铺，读回后只显示最后选中的店铺', async () => {
  const root = openHome('/home?view=all');
  const firstStoreOrder = { ...purchase, id: 'dafuyan-1', nameRaw: '达肤妍合成订单甲' };
  const secondStoreOrder = { ...purchase, id: 'yiling-1', nameRaw: '译龄合成订单' };
  const items = [firstStoreOrder, { ...firstStoreOrder, id: 'dafuyan-2', nameRaw: '达肤妍合成订单乙' }, secondStoreOrder];
  try {
    await act(async () => {
      fulfill({ urlPart: brands, status: 500, body: { error: { code: 'INTERNAL' } } });
      fulfill({ urlPart: schedule, status: 200, body: projectPlan });
      fulfill({ urlPart: lines, status: 200, body: { items, page: { ...page.page, total: items.length } } });
    });
    expect(textOf('[role="alert"]')).toContain('采购店铺归属暂未读出');
    click(button('重试'));
    chooseStore('brand:达肤妍');
    chooseStore('brand:译龄');
    expect(textOf('[role="status"]')).toContain('正在加载事项清单');
    expect(textOf(tracking)).not.toContain(firstStoreOrder.nameRaw);
    expect(textOf(tracking)).not.toContain(secondStoreOrder.nameRaw);

    await act(async () => {
      fulfill({ urlPart: brands, status: 200, body: [
        { lineId: 'dafuyan-1', brand: '达肤妍' },
        { lineId: 'dafuyan-2', brand: '达肤妍' },
        { lineId: 'yiling-1', brand: '译龄' },
      ] });
    });
    expect(document.querySelector('input[type="radio"][value="brand:译龄"]:checked')).not.toBeNull();
    expect(textOf(metrics)).toMatch(/进行中事项\s*1件/u);
    expect(textOf(tracking)).toContain(secondStoreOrder.nameRaw);
    expect(textOf(tracking)).not.toContain('达肤妍合成订单');
  } finally {
    act(() => { root.unmount(); });
  }
});

it('切换店铺保留交期风险、关注原因、搜索和排序，清除原负责人、分页及旧抽屉', async () => {
  const root = openHome('/home?view=risk&owner=buyer-a&signal=late&q=订单&sort=date&order=ascend&page=2&drawer=risk');
  try {
    await act(async () => {
      fulfill({ urlPart: brands, status: 200, body: [] });
      fulfill({ urlPart: schedule, status: 200, body: projectPlan });
      fulfill({ urlPart: lines, status: 200, body: page });
    });
    chooseStore('brand:达肤妍');
    expect(Object.fromEntries(new URLSearchParams(textOf('output')))).toEqual({
      store: 'dafuyan', view: 'risk', signal: 'late', q: '订单', sort: 'date', order: 'ascend',
    });
    expect(textOf(`${metrics} button[aria-pressed="true"]`)).toMatch(/交期风险\s*0行/u);
    checkRiskInboxLink('dafuyan');
    expect(document.querySelector<HTMLInputElement>('input[aria-label="搜索事项"]')?.value).toBe('订单');
    expect(textOf(tracking)).toContain('当前店铺暂无已确认归属的进行中事项');
    chooseStore('unassigned');
    expect(textOf(tracking)).toContain(purchaseName);
    expect(textOf(`${metrics} button[aria-pressed="true"]`)).toMatch(/交期风险\s*1行/u);
    checkRiskInboxLink('unassigned');
  } finally {
    act(() => { root.unmount(); });
  }
});

it('再次选择当前交期风险时保留负责人、原因、搜索与页码，并把焦点移到明细', async () => {
  const query = new URLSearchParams({ view: 'risk', owner: 'buyer-a', signal: 'late', q: '瓶盖', page: '2' });
  const root = openHome('/home?' + query);
  const items = Array.from({ length: 11 }, (_, index) => {
    const number = String(index + 1).padStart(2, '0');
    return { ...purchase, id: `line-${number}`, nameRaw: `瓶盖${number}` };
  });
  try {
    await act(async () => {
      fulfill({ urlPart: brands, status: 200, body: [] });
      fulfill({ urlPart: schedule, status: 200, body: projectPlan });
      fulfill({ urlPart: lines, status: 200, body: { items, page: { ...page.page, total: items.length } } });
    });
    const activeMetric = document.querySelector<HTMLButtonElement>(`${metrics} button[aria-pressed="true"]`);
    expect(activeMetric?.textContent).toContain('交期风险');
    expect(textOf(tracking)).toContain('瓶盖11');
    expect(textOf(tracking)).not.toContain('瓶盖01');
    if (activeMetric === null) throw new Error('缺少选中的交期风险按钮');
    click(activeMetric);
    expect(textOf('output')).toBe(query.toString());
    expect(textOf(tracking)).toContain('瓶盖11');
    expect(textOf(tracking)).not.toContain('瓶盖01');
    expect(document.activeElement).toBe(document.querySelector(`${tracking} h2`));
  } finally {
    act(() => { root.unmount(); });
  }
});

it.each([
  { address: '/home', view: '进行中事项', hasPureRisk: true, count: 4 },
  { address: '/home?view=watch', view: '需要关注', hasPureRisk: false, count: 4 },
  { address: '/home?view=watch&signal=overdue', view: '需要关注', hasPureRisk: true, count: 5 },
  { address: '/home?store=brand%3A第三店铺', view: '需要关注', hasPureRisk: true, count: 5 },
  { address: '/home?store=brand%3A第三店铺&view=all', view: '进行中事项', hasPureRisk: true, count: 5 },
  { address: '/home?view=risk', view: '交期风险', hasPureRisk: true, count: 4 },
  { address: '/home?signal=overdue', view: '需要关注', hasPureRisk: true, count: 5 },
  { address: '/home?signal=late', view: '需要关注', hasPureRisk: true, count: 5 },
  { address: '/home?drawer=risk', view: '需要关注', hasPureRisk: true, count: 5 },
])('首页 $address 的待关注统计与明细遵守兼容入口', async ({ address, view, hasPureRisk, count }) => {
  const root = openHome(address);
  const nextDue = purchase.nextDue;
  if (nextDue === null) throw new Error('合成风险缺少要货批次');
  const purchases = [
    { ...purchase, id: 'line-1', nameRaw: '已有要货的纯交期风险', nextDue: { ...nextDue, riskInboxEligible: true } },
    { ...purchase, id: 'line-2', nameRaw: '仍有异常的交期风险', openExceptionCount: 1, nextDue: { ...nextDue, riskInboxEligible: true } },
    { ...purchase, id: 'line-3', nameRaw: '服务端业务日尚未逾期', nextDue: { ...nextDue, overdueDays: null, dateFactoryRequired: null, riskInboxEligible: false } },
    { ...purchase, id: 'line-4', nameRaw: '交期待确认', stage: 'awaiting_date', nextDue: null },
    { ...purchase, id: 'line-5', nameRaw: '尚未建批', stage: 'no_batch', buyer: null, nextDue: null },
    { ...purchase, id: 'line-6', nameRaw: '按计划进行的订单', nextDue: null },
  ];
  try {
    await act(async () => {
      fulfill({ urlPart: brands, status: 200, body: purchases.map(({ id }) => ({ lineId: id, brand: '第三店铺' })) });
      fulfill({ urlPart: schedule, status: 200, body: projectPlan });
      fulfill({ urlPart: lines, status: 200, body: { ...page, items: purchases, page: { ...page.page, total: purchases.length } } });
    });
    expect(textOf(`${metrics} button[aria-pressed="true"]`)).toContain(view);
    expect(textOf(tracking).includes('已有要货的纯交期风险')).toBe(hasPureRisk);
    expect(textOf(tracking).includes('按计划进行的订单')).toBe(view === '进行中事项');
    expect(textOf(tracking)).toContain('仍有异常的交期风险');
    expect(textOf(tracking).includes('服务端业务日尚未逾期')).toBe(address !== '/home?signal=late');
    if (address === '/home') {
      expect(textOf(tracking)).toContain('交期待确认');
      expect(textOf(tracking)).toContain('尚未建批');
      expect(textOf(tracking)).toContain('进行中事项 · 6 件');
    }
    expect(textOf(metrics)).toMatch(new RegExp(`需要关注\\s*${count}件`, 'u'));
  } finally {
    act(() => { root.unmount(); });
  }
});

function checkRiskInboxLink(store: string) {
  const shortcut = document.querySelector<HTMLAnchorElement>(`${tracking} a[href^="/today?"]`);
  expect(shortcut?.textContent).toBe('查看风险批次清单');
  const address = new URL(shortcut?.getAttribute('href') ?? '', 'https://supply.example');
  expect(address.pathname).toBe('/today');
  expect(address.searchParams.get('view')).toBe('risk');
  expect(address.searchParams.get('store')).toBe(store);
  expect(address.searchParams.has('reason')).toBe(false);
  const home = new URLSearchParams(address.searchParams.get('backToHomeRisk') ?? '');
  expect(Object.fromEntries(home)).toEqual({ store, view: 'risk', signal: 'late', q: '订单', sort: 'date', order: 'ascend' });
}

function chooseStore(value: string) {
  const control = document.querySelector<HTMLInputElement>(`input[type="radio"][value="${value}"]`);
  if (control === null) throw new Error(`找不到店铺 ${value}`);
  click(control);
}

function openHome(address: string) {
  const router: unknown = requireWeb('react-router');
  if (typeof router !== 'object' || router === null || !('Routes' in router) || !('Route' in router) || !('Outlet' in router)) {
    throw new Error('缺少路由组件');
  }
  const outlet = router.Outlet;
  function HomeShell() {
    const [search] = useHostSearch();
    return element('div', { children: [
      element('output', { key: 'address', children: search.toString() }),
      element(outlet, { key: 'home', context: { nav: [], procurementDate: '2026-11-28' } }),
    ] });
  }
  const route = element(router.Route, { element: element(HomeShell), children: element(router.Route, { path: '/home', element: element(DirectorHomePage) }) });
  return mount(memoryRouter(antdApp(element(router.Routes, { children: route })), address));
}
