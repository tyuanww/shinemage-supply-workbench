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
    expect(textOf(metrics)).toContain('进行中事项1件');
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
    expect(riskShortcut('dafuyan')).toMatch(/交期风险\s*0行/u);
    expect(document.querySelector<HTMLInputElement>('input[aria-label="搜索事项"]')?.value).toBe('订单');
    expect(textOf(tracking)).toContain('当前店铺暂无已确认归属的进行中事项');
    chooseStore('unassigned');
    expect(textOf(tracking)).toContain(purchaseName);
    expect(riskShortcut('unassigned')).toMatch(/交期风险\s*1行/u);
  } finally {
    act(() => { root.unmount(); });
  }
});

function riskShortcut(store: string) {
  const shortcut = document.querySelector<HTMLAnchorElement>(`${metrics} a[href^="/today?"]`);
  expect(shortcut?.getAttribute('aria-pressed')).toBeNull();
  const address = new URL(shortcut?.getAttribute('href') ?? '', 'https://supply.example');
  expect(address.pathname).toBe('/today');
  expect(address.searchParams.get('view')).toBe('risk');
  expect(address.searchParams.get('store')).toBe(store);
  expect(address.searchParams.has('reason')).toBe(false);
  const home = new URLSearchParams(address.searchParams.get('backToHomeRisk') ?? '');
  expect(Object.fromEntries(home)).toEqual({ store, view: 'risk', signal: 'late', q: '订单', sort: 'date', order: 'ascend' });
  return shortcut?.textContent;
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
