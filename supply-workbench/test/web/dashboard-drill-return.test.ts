// @vitest-environment happy-dom
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DashboardPage } from '../../apps/web/src/pages/dashboard/DashboardPage.js';
import { act, button, calls, click, element, fulfill, installFetch, installMatchMedia, mount, resetDom, textOf, waitFor } from './party-preview-dom.js';

const requireWeb = createRequire(path.join(process.cwd(), 'apps/web/package.json'));
const orders = Array.from({ length: 16 }, (_, index) => ({
  orderLineId: `line-${index + 1}`, poRaw: `采购单 ${index + 1}`, nameRaw: '样例商品',
}));
const dialog = '[role="dialog"]';
let page: ReturnType<typeof mount> | undefined;

afterEach(async () => {
  await act(() => page?.unmount());
  page = undefined;
  resetDom();
});

it('从采购逾期第 2 页进入订单再返回，恢复相同分页和订单链接的焦点', async () => {
  start('/dashboard?view=buyers&lane=finished');
  const buyer = { buyer: { id: 'buyer', name: '采购员' }, openLines: 16, openBatches: 16, overdue: 16, dueToday: 0,
    missingDate: 0, openExceptions: null, followUpsInPeriod: null };
  const others = Array.from({ length: 20 }, (_, index) => ({
    ...buyer, buyer: { id: `buyer-${index + 1}`, name: `其他采购员 ${index + 1}` }, openBatches: 20, overdue: 20,
  }));
  const buyers = { rows: [...others, buyer], unassignedExceptions: null };
  await respond('/dashboard/buyers?', buyers);
  await goToSecondPage('.dashboard-buyer-layout');
  click(button('采购员，逾期 16 批'));
  const drill = { kind: 'overdue', items: orders.map((order, index) => ({ ...order, id: `batch-${index + 1}`, confirmedOn: '2026-10-01' })) };
  await respond('/dashboard/buyers/drill?', drill);
  await leaveFromSecondPage();
  expect(new URLSearchParams(window.location.search).get('lane')).toBe('finished');
  await respond('/dashboard/buyers?', buyers);
  await respond('/dashboard/buyers/drill?', drill);
  await expectOriginalOrder();
  click(button('Close'));
  await waitFor(() => document.activeElement === button('采购员，逾期 16 批'));
  expect(document.querySelector('.dashboard-buyer-layout .ant-pagination-item-active')?.textContent).toBe('2');
});

it('从供应商样本第 2 页进入订单再返回，恢复相同样本分页和订单链接的焦点', async () => {
  start('/dashboard?view=suppliers&lane=finished');
  const figure = { numerator: 16, denominator: 16, n: 16 };
  const suppliers = { rows: [{ partyId: 'supplier', displayName: '样例供应商', dueBatches: figure, onTime: figure,
    averageDelayDays: figure, overdueNow: figure, dateChanges: figure, noteReturnDays: figure, openExceptions: figure, weekly: [] }] };
  const sample = { rows: [], detail: orders.map((order, index) => ({ ...order, batchId: `batch-${index + 1}`,
    firstConfirmedDate: '2026-10-01', lastReceivedOn: null, onTime: false })) };
  await respond('/dashboard/suppliers?', suppliers);
  click(button('样例供应商'));
  await respond('partyId=supplier', sample);
  await leaveFromSecondPage();
  expect(new URLSearchParams(window.location.search).get('lane')).toBe('finished');
  await respond('/dashboard/suppliers?', suppliers);
  await respond('partyId=supplier', sample);
  await expectOriginalOrder();
});

function start(address: string) {
  installMatchMedia();
  installFetch();
  window.history.replaceState(null, '', address);
  const router: unknown = requireWeb('react-router');
  if (typeof router !== 'object' || router === null || !('BrowserRouter' in router) || !('Routes' in router) || !('Route' in router)) {
    throw new Error('没有浏览器路由');
  }
  page = mount(element(router.BrowserRouter, { children: element(router.Routes, { children: [
    element(router.Route, { key: 'board', path: '/dashboard', element: element(DashboardPage) }),
    element(router.Route, { key: 'order', path: '/lines/:id', element: element('p', { children: '订单详情' }) }),
  ] }) }));
}

async function respond(urlPart: string, body: unknown) {
  await waitFor(() => calls.some((call) => call.url.includes(urlPart) && call.signal?.aborted !== true));
  await act(async () => { fulfill({ urlPart, status: 200, body }); });
}

async function goToSecondPage(table: string) {
  const selector = `${table} li[title="2"]`;
  await waitFor(() => document.querySelector(selector) !== null);
  const secondPage = document.querySelector<HTMLElement>(selector);
  if (secondPage === null) throw new Error('没有第 2 页');
  click(secondPage);
}

async function leaveFromSecondPage() {
  await goToSecondPage(dialog);
  const order = `${dialog} a[href^="/lines/line-16?"]`;
  await waitFor(() => document.querySelector(order) !== null);
  const link = document.querySelector<HTMLElement>(order);
  if (link === null) throw new Error('第 2 页没有采购单');
  click(link);
  await waitFor(() => textOf('body') === '订单详情');
  expect(new URLSearchParams(window.location.search).get('focusBatch')).toBe('batch-16');
  await act(() => window.history.back());
  await waitFor(() => window.location.pathname === '/dashboard');
}

async function expectOriginalOrder() {
  await waitFor(() => document.querySelector(`${dialog} tbody a`) !== null);
  expect(document.querySelector(`${dialog} .ant-pagination-item-active`)?.textContent).toBe('2');
  await waitFor(() => document.activeElement?.getAttribute('href')?.startsWith('/lines/line-16?') === true);
}
