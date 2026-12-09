// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import type { StuckDashboard } from '../../packages/contracts/src/index.js';
import { localDate } from '../../packages/domain/src/index.js';
import { DashboardPage } from '../../apps/web/src/pages/dashboard/DashboardPage.js';
import { ActorRoles } from '../../apps/web/src/shared/actor.js';
import { act, button, calls, click, element, fulfill, installFetch, installMatchMedia, memoryRouter, mount, resetDom, textOf, waitFor } from './party-preview-dom.js';
import { stuckItem } from './w07-rows.js';

const older = stuckItem({ batchId: 'older', stage: 'confirmed', daysInStage: 41, nameRaw: '旧批次' });
const pending = stuckItem({ batchId: 'latest-pending', stage: 'awaiting_date', daysInStage: 0, nameRaw: '待确认的最新批次' });
const late = { ...older, batchId: 'overdue', nameRaw: '逾期批次', dateBuyerConfirmed: localDate('2026-10-01') };
const base: StuckDashboard = {
  asOf: localDate('2026-10-12'),
  kpis: { openBatches: 201, overdue: 1, awaitingDate: 1, shippedNotReceived: 0 },
  distribution: [],
  causeCounts: { missing_owner: 201, missing_factory: 201, supplier_pending: 0, missing_date: 1, exception_open: 0, aged_15: 200, bom_missing: 0, factory_demand_unlinked: 0 },
  total: 201,
  page: 1,
  pageSize: 50,
  items: [older],
};
const suppliersPath = '/api/v1/dashboard/suppliers?';
const buyersPath = '/api/v1/dashboard/buyers?';
const schedulePath = '/api/v1/plan/progress?';

let page: ReturnType<typeof mount> | undefined;
afterEach(async () => {
  await act(() => page?.unmount());
  page = undefined;
  resetDom();
});

it('协调总览并行读取首屏，所有区块有结果后一起显示，失败项可单独重试', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(ActorRoles, { roles: ['manager'], children: element(DashboardPage) }),
    '/dashboard?lane=finished&from=2026-09-01&to=2026-09-30'));
  await waitFor(() => [suppliersPath, buyersPath, schedulePath, '/api/v1/dashboard/stuck?']
    .every((path) => calls.some(({ url }) => url.startsWith(path))));

  await respond('lane=finished', base);
  expect(textOf('body')).not.toContain('卡点清单（201 批）');
  await respondSummary(buyersPath, { body: { rows: [], unassignedExceptions: 0 } });
  await respondSummary(suppliersPath, { body: { error: { code: 'INTERNAL' } }, status: 503 });
  expect(textOf('body')).not.toContain('协同摘要');
  await respondSummary(schedulePath, { body: scheduleResult('2026-09-01', '2026-09-30') });

  expect(textOf('body')).toContain('卡点清单（201 批）');
  expect(textOf('body')).toContain('供应商风险没有读出来');
  expect(textOf('body')).toContain('当前线别没有已分派的开放批次');
  expect(textOf('body')).toMatch(/受阻排期\s*2 项/);
  click(button('重试供应商风险'));
  expect(textOf('body')).toContain('卡点清单（201 批）');
  expect(calls.filter(({ url }) => url.startsWith(suppliersPath))).toHaveLength(1);
  expect(calls.some(({ url }) => url.startsWith(buyersPath) || url.startsWith(schedulePath) || url.includes('/dashboard/stuck?'))).toBe(false);
  await respondSummary(suppliersPath, { body: { rows: [] } });
  expect(textOf('body')).toContain('当前线别没有已归属的逾期或开放异常');
  expect(textOf('body')).not.toContain('供应商风险没有读出来');
});

it('卡点首次失败时可在排期仍加载期间重试', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(ActorRoles, { roles: ['manager'], children: element(DashboardPage) }),
    '/dashboard?lane=finished&from=2026-09-01&to=2026-09-30'));
  await respondSummary(suppliersPath, { body: { rows: [] } });
  await respondSummary(buyersPath, { body: { rows: [], unassignedExceptions: 0 } });
  await respondSummary('/api/v1/dashboard/stuck?', { body: {}, status: 503 });

  expect(textOf('body')).toContain('看板没有读出来');
  click(button('重试'));
  await respond('lane=finished', base);
  expect(textOf('body')).not.toContain('卡点清单（201 批）');
  expect(calls.map(({ url }) => url)).toEqual([`${schedulePath}from=2026-09-01&to=2026-09-30`]);

  await respondSummary(schedulePath, { body: scheduleResult('2026-09-01', '2026-09-30') });
  expect(textOf('body')).toContain('卡点清单（201 批）');
  expect(textOf('body')).toMatch(/受阻排期\s*2 项/);
});

it('切换线别时一起读取新线别结果，沿用同一期间的排期汇总', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(ActorRoles, { roles: ['manager'], children: element(DashboardPage) }),
    '/dashboard?lane=finished&from=2026-09-01&to=2026-09-30'));
  await respond('lane=finished', base);
  await respondEmptyOverview('2026-09-01', '2026-09-30');
  expect(textOf('tbody')).toContain('旧批次');
  expect(textOf('body')).toMatch(/受阻排期\s*2 项/);

  const material = document.querySelector<HTMLInputElement>('[aria-label="线别"] input[value="material"]');
  if (material === null) throw new Error('没有物料线别选项');
  click(material);
  await respond('lane=material', { ...base, items: [pending] });
  await respondSummary(buyersPath, { body: { rows: [], unassignedExceptions: 0 } });
  expect(calls.filter(({ url }) => url.startsWith(schedulePath))).toHaveLength(0);
  expect(textOf('body')).toContain('正在读取协调总览');
  expect(textOf('tbody')).toBe('');

  await respondSummary(suppliersPath, { body: { rows: [] } });
  expect(textOf('tbody')).toContain('待确认的最新批次');
  expect(textOf('body')).toMatch(/受阻排期\s*2 项/);
});

it('切换到采购负荷只读取所选页签，旧供应商查询完成后不替换结果', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(ActorRoles, { roles: ['manager'], children: element(DashboardPage) }),
    '/dashboard?view=suppliers&lane=material&from=2026-06-01&to=2026-06-30'));
  await waitFor(() => calls.some(({ url }) => url.startsWith(suppliersPath)));
  const [previous] = calls;
  expect(previous?.url).toBe(`${suppliersPath}from=2026-06-01&to=2026-06-30&lane=material`);
  expect(calls).toHaveLength(1);
  const next = document.querySelector<HTMLAnchorElement>('nav[aria-label="管理看板视图"] a[href*="view=buyers"]');
  if (next === null || previous === undefined) throw new Error('没有采购负荷入口或供应商请求');
  click(next);
  await waitFor(() => calls.some(({ url }) => url.startsWith(buyersPath)));
  expect(previous.signal?.aborted).toBe(true);
  expect(calls.at(-1)?.url).toBe(`${buyersPath}from=2026-06-01&to=2026-06-30&lane=material`);
  await respondSummary(buyersPath, { body: { rows: [], unassignedExceptions: null } });
  await act(async () => { previous.resolve(new Response(JSON.stringify({ rows: [] }))); });
  expect(textOf('body')).toContain('已归属负责人');
  expect(textOf('body')).not.toContain('供应商交付');
});

it('卡点翻页和卡片下钻沿用所选线别并显示服务端匹配清单', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(DashboardPage), '/dashboard?lane=finished'));
  await respond('lane=finished', base);
  expect(textOf('body')).not.toContain('截至今日');
  expect(textOf('body')).toContain('开放批次');
  expect(textOf('tbody')).toContain('旧批次');
  expect(textOf('body')).toContain('卡点清单（201 批）');

  const lastPage = document.querySelector<HTMLElement>('.ant-pagination-item-5');
  if (lastPage === null) throw new Error('缺少第 5 页');
  click(lastPage);
  await respond('lane=finished&page=5', { ...base, page: 5, items: [pending] });
  expect(textOf('tbody')).toContain('待确认的最新批次');

  click(button('逾期1批'));
  await respond('lane=finished&card=overdue', { ...base, total: 1, items: [late] });
  expect(button('逾期1批').getAttribute('aria-pressed')).toBe('true');
  expect(textOf('tbody')).toContain('逾期批次');
  expect(textOf('tbody')).toContain(' · 逾期');

  click(button('待确认日期1批'));
  await respond('lane=finished&stage=awaiting_date', { ...base, total: 1, items: [pending] });
  expect(textOf('tbody')).toContain('待确认的最新批次');
  expect(calls.every((call) => call.url.startsWith('/api/v1/dashboard/bottlenecks?'))).toBe(true);
});

it('同单同品同日的要货批次按序号区分，抽屉链接定位所选批次', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(ActorRoles, { roles: ['manager'], children: element(DashboardPage) }),
    '/dashboard?lane=finished&from=2026-10-01&to=2026-10-31'));
  const shared = { ...older, poRaw: 'PO-01', nameRaw: '面膜', orderLineId: 'line-01', dateBuyerConfirmed: localDate('2026-10-20') };
  await respond('lane=finished', { ...base, total: 2, items: [
    { ...shared, batchId: 'batch-1', batchSeq: 1 },
    {
      ...shared, batchId: 'batch-2', batchSeq: 2,
      waitingOn: { kind: 'internal', partyId: null, displayName: null, reason: 'internal_note' },
      fulfillment: {
        unit: '件', unshippedQty: 0, inTransitQty: 1234.5678, receivedQty: 0, verifiedShippedQty: 1234.5678, verifiedReceivedQty: 0,
        overShippedQty: 0, overReceivedQty: 0, receiptWithoutShipmentQty: 0, reviewCount: 0,
      },
    },
  ] });
  await respondEmptyOverview('2026-10-01', '2026-10-31');

  expect(button('查看卡点明细 PO-01 第 1 批').textContent).toContain('第 1 批');
  click(button('查看卡点明细 PO-01 第 2 批'));
  const dialog = '[role="dialog"]';
  await waitFor(() => textOf(dialog).includes('第 2 批'));
  expect(textOf(dialog)).toContain('要货批次');
  expect(textOf(dialog)).toContain('内部（等回单）');
  expect(textOf(dialog)).toContain('内部负责人');
  expect(textOf(dialog)).toContain('未发 0 件');
  expect(textOf(dialog)).toContain('在途 1,234.5678 件');
  expect(textOf(dialog)).toContain('实收 0 件');
  const detail = document.querySelector(`${dialog} a`);
  expect(detail?.textContent).toBe('核对本批记录');
  const target = new URL(detail?.getAttribute('href') ?? '', 'https://workbench.test');
  expect(target.pathname).toBe('/lines/line-01');
  expect(target.searchParams.get('focusBatch')).toBe('batch-2');
  expect(Object.fromEntries(new URLSearchParams(target.searchParams.get('backToStuck') ?? ''))).toMatchObject({
    lane: 'finished', stuckBatch: 'batch-2',
  });
  click(button('Close'));
  await waitFor(() => document.querySelector('.ant-drawer-open') === null);
  click(button('查看卡点明细 PO-01 第 1 批'));
  await waitFor(() => textOf(dialog).includes('第 1 批'));
  expect(textOf(dialog)).toContain('数量待核');
  expect(textOf(dialog)).toContain('未发 —');
});

it('从已发待收下钻保留线别，列出仍有在途量的部分收货批次', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(DashboardPage), '/dashboard?lane=finished'));
  const receipt = stuckItem({ batchId: 'partial', stage: 'partially_received', daysInStage: 0, nameRaw: '合成待收批次' });
  const board = { ...base, kpis: { ...base.kpis, shippedNotReceived: 1 } };
  await respond('lane=finished', board);

  const filter = button('已发待收1批');
  click(filter);
  await respond('lane=finished&card=in_transit', { ...board, total: 1, items: [receipt] });
  expect(textOf('body')).toContain('合成待收批次');
  expect(button('已发待收1批').getAttribute('aria-pressed')).toBe('true');
});

it('旧卡点链接按服务端实际展示的页码返回并保留筛选', async () => {
  installMatchMedia();
  installFetch();
  const address = '/dashboard?view=legacy&lane=finished&card=overdue&page=99';
  page = mount(memoryRouter(element(ActorRoles, { roles: ['manager'], children: element(DashboardPage) }), address));
  const visible = { ...base, total: 151, page: 4, items: [{ ...late, poRaw: 'PO-01', batchSeq: 2, orderLineId: 'line-01' }] };
  await respond('lane=finished&card=overdue&page=99', visible);
  const period = new URLSearchParams(calls.find(({ url }) => url.startsWith(schedulePath))?.url.split('?')[1]);
  await respondEmptyOverview(period.get('from') ?? '', period.get('to') ?? '');
  click(button('查看卡点明细 PO-01 第 2 批'));
  await respond('lane=finished&card=overdue&page=4', visible);
  const selector = '[role="dialog"] a';
  await waitFor(() => textOf(selector) === '核对本批记录');
  const detail = new URL(document.querySelector(selector)?.getAttribute('href') ?? '', 'https://workbench.test');
  expect(detail.searchParams.get('backToStuck')).toBe('view=legacy&lane=finished&card=overdue&page=4&stuckBatch=overdue');
  expect(document.querySelector('.ant-pagination-item-active')?.textContent).toBe('4');
});

it('卡点读取失败先显示重试，重试成功后把消失的批次提示放在原清单焦点旁', async () => {
  installMatchMedia();
  installFetch();
  const address = '/dashboard?lane=finished&card=overdue&page=4&stuckBatch=gone';
  page = mount(memoryRouter(element(DashboardPage), address));
  await waitFor(() => calls.some(({ url }) => url.startsWith('/api/v1/dashboard/stuck?')));
  await act(async () => { fulfill({ urlPart: '/api/v1/dashboard/stuck?', status: 503, body: {} }); });
  await waitFor(() => textOf('body').includes('看板没有读出来'));
  expect(textOf('body')).not.toContain('原批次已不在');
  click(button('重试'));
  await respond('lane=finished&card=overdue&page=4', { ...base, page: 4, items: [late] });
  const list = document.querySelector('[aria-label="卡点明细"]');
  const alert = list?.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain('原批次已不在当前卡点清单，原筛选已保留。');
  expect(alert?.compareDocumentPosition(list?.querySelector('table') ?? document.body)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(document.activeElement).toBe(list);
  expect(textOf('body')).toContain('当前筛选 逾期');
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  click(button('关闭提示'));
  await waitFor(() => !textOf('body').includes('原批次已不在'));
  expect(document.querySelector('.ant-pagination-item-active')?.textContent).toBe('4');
  expect(textOf('body')).toContain('当前筛选 逾期');
});

it('手机卡点先显示具体批次，旧链接的报表期间不参与当日快照', async () => {
  installMatchMedia();
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.startsWith('(max-width'), addEventListener: () => undefined, removeEventListener: () => undefined,
  }));
  installFetch();
  page = mount(memoryRouter(element(DashboardPage), '/dashboard?lane=finished&from=2025-01-01&to=2025-02-01'));
  const request = calls.find(({ url }) => url.startsWith('/api/v1/dashboard/stuck?'));
  const search = new URLSearchParams(request?.url.split('?')[1]);
  expect(search.get('from')).not.toBe('2025-01-01');
  expect(search.get('from')).toBe(search.get('to'));
  await respond('lane=finished', { ...base, total: 1, items: [{ ...older, poRaw: 'PO-01', batchSeq: 3 }] });

  expect(textOf('thead')).toContain('采购单 / 批次');
  expect(button('查看卡点明细 PO-01 第 3 批').textContent).toContain('第 3 批');
  expect(textOf('[aria-label="卡点明细"] [aria-label="卡点批次筛选"]')).toContain('全部开放批次');
  const cause = document.querySelector<HTMLSelectElement>('[aria-label="卡点明细"] select');
  expect(cause?.labels?.[0]?.textContent).toBe('卡点原因');
  expect(textOf('[aria-label="卡点明细"] h2')).toBe('卡点清单（1 批）');
  expect(document.querySelector('[aria-label="期间"]')).toBeNull();
  expect(calls.some(({ url }) => url === '/api/v1/dashboard/bottlenecks?from=2026-10-12&to=2026-10-12')).toBe(true);
});

it('阶段停留可筛选当前线别清单，零批次数不生成操作', async () => {
  installMatchMedia();
  installFetch();
  page = mount(memoryRouter(element(DashboardPage), '/dashboard?lane=finished'));
  const distribution = [{ stage: 'confirmed', buckets: { '0-3': 0, '4-7': 0, '8-14': 0, '15+': 1 } }] as const;
  await respond('lane=finished', { ...base, distribution: [...distribution] });
  const table = document.querySelector('[aria-label="各批次阶段停留天数分布"]');
  const cell = table?.querySelector('button');
  if (cell === undefined || cell === null) throw new Error('没有阶段停留筛选按钮');
  expect(table?.querySelectorAll('button')).toHaveLength(1);
  expect(cell.getAttribute('aria-label')).toContain('15+ 天 1 批');
  click(cell);
  await respond('lane=finished&stage=confirmed&bucket=15%2B', { ...base, total: 1, distribution: [...distribution] });
  expect(cell.getAttribute('aria-pressed')).toBe('true');
  expect(textOf('[aria-label="卡点明细"] h2')).toBe('卡点清单（1 批）');
});

async function respond(filter: string, body: StuckDashboard): Promise<void> {
  const urlPart = '/api/v1/dashboard/stuck?';
  await waitFor(() => calls.some((call) => call.url.startsWith(urlPart)));
  expect(calls.find((call) => call.url.startsWith(urlPart))?.url).toMatch(new RegExp(`&${filter}$`));
  await act(async () => { fulfill({ urlPart, status: 200, body }); });
}

async function respondSummary(urlPart: string, { body, status = 200 }: { readonly body: unknown; readonly status?: number }): Promise<void> {
  await waitFor(() => calls.some((call) => call.url.startsWith(urlPart)));
  await act(async () => { fulfill({ urlPart, status, body }); });
}

async function respondEmptyOverview(from: string, to: string): Promise<void> {
  await respondSummary(suppliersPath, { body: { rows: [] } });
  await respondSummary(buyersPath, { body: { rows: [], unassignedExceptions: null } });
  await respondSummary(schedulePath, { body: scheduleResult(from, to) });
}

function scheduleResult(from: string, to: string) {
  return { from, to, total: 3, done: 1, overdue: 1, blocked: 2, completionRate: 1 / 3, byOwner: [], bySupplier: [], byFactory: [] };
}
