import { createRequire } from 'node:module';
import { text } from 'node:stream/consumers';
import type { ReadableStream } from 'node:stream/web';
import { expect, it } from 'vitest';
import { entityId, type Role } from '../../packages/domain/src/index.js';
import { AppRoutes } from '../../apps/web/src/app/routes.js';

const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));

it('采购打开看板是 403，页面请求没有发出', async () => {
  const calls: string[] = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    return new Response('{}', { status: 500 });
  };
  try {
    const html = await render('/dashboard', ['buyer']);
    expect(html).toContain('这个角色看不到这页。');
    expect(html).not.toContain('管理看板');
    expect(calls.some((url) => url.includes('/api/v1/dashboard'))).toBe(false);
  } finally {
    globalThis.fetch = previous;
  }
});

it.each(['/dashboard?view=meeting', '/members?view=cards', '/reports', '/reports/r1', '/reports/r1/print', '/REPORTS/r1/print'])('采购和审核人直接打开 %s 时被拒', async (path) => {
  for (const role of ['buyer', 'reviewer'] satisfies Role[]) {
    const html = await render(path, [role]);
    expect(html).toContain('这个角色看不到这页。');
    expect(html).not.toContain('aria-label="管理视图"');
    expect(html).not.toContain('class="report-print"');
  }
});

it.each([
  { path: '/dashboard', title: '协调总览', label: '协调总览' },
  { path: '/dashboard/', title: '协调总览', label: '协调总览' },
  { path: '/dashboard?view=suppliers', title: '供应商表现', label: '供应商表现' },
  { path: '/dashboard?view=buyers', title: '采购负荷', label: '采购负荷' },
])('$path 用面包屑标出当前管理视图', async ({ path, title, label }) => {
  const html = await render(path, ['lead']);
  expect(html).toContain(`>${title}</h1>`);
  expect(html).not.toContain('这个角色看不到这页。');
  const breadcrumb = html.match(/<nav[^>]*aria-label="当前位置"[^>]*>.*?<\/nav>/)?.[0];
  expect(breadcrumb).toContain('管理看板');
  expect(breadcrumb).toContain(`>${label}<`);
  expect(html).not.toContain('aria-label="管理视图"');
});

it.each(['/dashboard', '/dashboard?view=suppliers', '/dashboard?view=buyers', '/members?view=cards', '/progress/schedule?lens=risk'])('%s 从同一个管理看板导航入口定位', async (path) => {
  const nav = mainNavigation(await render(path, ['manager']));
  expect(nav).toMatch(/<a[^>]*aria-label="管理看板"[^>]*aria-current="page"/);
  expect(nav).not.toMatch(/aria-label="(?:供应商表现|采购负荷|成员|排期任务进度)"/);
});

it.each(['buyer', 'admin'] satisfies Role[])('%s 从主导航直接进入新品开发，产品档案保留两个视图', async (role) => {
  const root = mainNavigation(await render('/home', [role]));
  expect(root).toMatch(/<button[^>]*aria-label="产品档案"/);
  expect(root).toMatch(/aria-label="采购履约".*aria-label="新品开发"[^>]*href="\/progress\/development".*aria-label="产品档案"/);
  expect(root).not.toContain('href="/products?view=showcase"');
  const group = mainNavigation(await render('/products', [role]));
  expect(group).toContain('aria-label="返回主导航"');
  expect([...group.matchAll(/<a[^>]*aria-label="([^"]+)"/g)].map(([, label]) => label)).toEqual(['橱窗', '档案列表']);
});

it.each([
  { path: '/products', current: '档案列表', search: 'view=table' },
  { path: '/products?view=table', current: '档案列表', search: 'view=table' },
  { path: '/products?view=showcase', current: '橱窗', search: 'view=showcase' },
  { path: '/products/id?view=showcase&card=stock', current: '档案列表', search: 'view=table' },
  { path: '/products/id?card=stock', state: { catalogSearch: '?view=showcase&q=abc&page=2' }, current: '橱窗', search: 'q=abc&amp;page=2&amp;view=showcase' },
])('$path 的产品侧栏标记 $current，详情沿用来源筛选', async ({ path, state, current, search }) => {
  const nav = mainNavigation(await render({ path, state }, ['buyer']));
  const selected = nav.match(/<a[^>]*aria-current="page"[^>]*>/)?.[0];
  expect(selected).toContain(`aria-label="${current}"`);
  expect(selected).toContain(`href="/products?${search}"`);
  expect(nav.match(/aria-current="page"/g)).toHaveLength(1);
});

it.each([
  ['/home', ['首页']],
  ['/today?view=arrivals', ['采购履约', '在途待收']],
  ['/today?group=owner', ['采购履约', '今日排期']],
  ['/lines?lens=delivery&store=dafuyan', ['采购履约', '按店铺交付']],
  ['/progress/schedule?lens=risk&preset=custom&from=2026-11-16&to=2026-11-22', ['采购履约', '管理看板', '排期任务进度']],
  ['/progress?view=schedule', ['采购履约', '订单与任务排期']],
  ['/progress/development?planScope=unknown', ['新品开发']],
  ['/progress?view=development&lens=risk', ['新品开发']],
  ['/lines', ['采购履约', '订单查询']],
  ['/lines/id', ['采购履约', '订单查询', '订单行详情']],
  ['/products', ['产品档案', '档案列表']],
  ['/products?view=showcase', ['产品档案', '橱窗']],
  ['/products/id?card=stock', ['产品档案', '产品详情', '库存']],
  ['/imports/id', ['数据接入', '导入批次']],
  ['/master?tab=unlinked&scope=active', ['数据接入', '关联待处理', '当前关联诊断']],
  ['/reports/id', ['周报详情']],
  ['/parties/id', ['主体详情']],
  ['/settings?entity=orders', ['系统设置', '审计']],
  ['/settings?entity=orders&section=settings', ['系统设置', '阈值']],
] satisfies [string, string[]][])('%s 的桌面顶栏只显示一条完整路径', async (path, labels) => {
  const html = await render(path, ['admin']);
  expect(html.match(/aria-label="当前位置"/g)).toHaveLength(1);
  expect(html.match(/<header\b[^>]*\bshell-header\b[^>]*>/g)).toHaveLength(1);
  const header = html.match(/<header\b[^>]*>(.*?)<\/header>/s)?.[1] ?? '';
  const nav = header.match(/<nav[^>]*aria-label="当前位置"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
  const trail = [...nav.matchAll(/<li\b[^>]*>\s*<a\b[^>]*>([^<]+)<\/a>\s*<\/li>/gs)].map((match) => match[1]);
  expect(nav).toMatch(/^<ol\b/);
  expect(trail).toEqual(labels);
  expect(nav).toMatch(new RegExp(`<a[^>]*aria-current="page"[^>]*>${labels.at(-1)}<`));
});

it.each(['/master?tab=owner-map', '/settings', '/reports/id', '/lines/id/unknown', '/progress/schedule?lens=risk', '/progress?view=schedule&lens=risk', '/progress?lens=risk',
  '/progress?view=unknown&lens=risk', '/progress?view=&lens=risk', '/progress/schedule//?lens=risk', '/progress///?view=schedule&lens=risk'])('无权或不存在的页面 %s 不显示业务路径', async (path) => {
  expect(await render(path, ['buyer'])).not.toContain('aria-label="当前位置"');
});

it.each<{ path: string; role: Role; state?: unknown; current: string; links: readonly (readonly [string, string])[] }>([
  { path: '/home', role: 'manager', current: '首页', links: [] },
  { path: '/dashboard?preset=custom&from=2026-11-16&to=2026-11-22', role: 'lead', current: '协调总览', links: [
    ['采购履约', '/today'],
    ['管理看板', '/dashboard?preset=custom&from=2026-11-16&to=2026-11-22'],
  ] },
  { path: '/dashboard?view=stuck&preset=custom&from=2026-11-16&to=2026-11-22', role: 'lead', current: '协调总览', links: [
    ['采购履约', '/today'],
    ['管理看板', '/dashboard?view=stuck&preset=custom&from=2026-11-16&to=2026-11-22'],
  ] },
  { path: '/dashboard?view=suppliers&preset=custom&from=2026-11-16&to=2026-11-22', role: 'lead', current: '供应商表现', links: [
    ['采购履约', '/today'],
    ['管理看板', '/dashboard?preset=custom&from=2026-11-16&to=2026-11-22'],
  ] },
  { path: '/members?member=member-id&q=abc&view=cards', role: 'lead', current: '成员', links: [
    ['采购履约', '/today'],
    ['管理看板', '/dashboard'],
  ] },
  { path: '/progress/schedule?lens=risk&lane=purchase&preset=custom&from=2026-11-16&to=2026-11-22', role: 'lead', current: '排期任务进度', links: [
    ['采购履约', '/today'],
    ['管理看板', '/dashboard?preset=custom&from=2026-11-16&to=2026-11-22&lane=purchase'],
  ] },
  { path: '/progress/schedule?lens=risk&risk=blocked', role: 'lead', current: '排期任务进度',
    state: { detailOrigin: { sourceKey: 'coordination', detailPath: '/dashboard?lane=finished&card=overdue&page=2', sourceLink: 'coordination-schedule-metric' } },
    links: [['采购履约', '/today'], ['管理看板', '/dashboard?lane=finished&card=overdue&page=2']],
  },
  { path: '/today?view=arrivals&actionReturn=group%3Dwaiting', role: 'buyer', current: '在途待收', links: [['采购履约', '/today?group=waiting']] },
  { path: '/lines?lens=delivery&store=dafuyan', role: 'buyer', current: '按店铺交付', links: [['采购履约', '/today']] },
  { path: '/progress?view=schedule&store=dafuyan', role: 'buyer', current: '订单与任务排期', links: [['采购履约', '/today']] },
  { path: '/lines/id#batch', state: { lineDeskSearch: 'q=abc&store=dafuyan' }, role: 'buyer', current: '订单行详情', links: [['采购履约', '/today'], ['订单查询', '/lines?q=abc&store=dafuyan']] },
  { path: '/lines/id#follow-up?backToDelivery=store%3Ddafuyan%26page%3D2%26riskLine%3Did', role: 'buyer', current: '订单行详情', links: [
    ['采购履约', '/today'],
    ['按店铺交付', '/lines?store=dafuyan&page=2&riskLine=id&lens=delivery'],
  ] },
  { path: '/lines/id?backToProgress=store%3Ddafuyan%26focusLine%3Did', role: 'buyer', current: '订单行详情', links: [
    ['采购履约', '/today'],
    ['按店铺交付', '/lines?store=dafuyan&focusLine=id&lens=delivery'],
  ] },
  { path: '/products?q=abc&page=2&view=table', role: 'buyer', current: '档案列表', links: [
    ['产品档案', '/products?q=abc&page=2&view=showcase'],
  ] },
  { path: '/products/id?card=stock', state: { catalogSearch: '?view=showcase&q=abc&page=2' }, role: 'buyer', current: '库存', links: [
    ['产品档案', '/products?view=showcase&q=abc&page=2'], ['产品详情', '/products/id'],
  ] },
  { path: '/products/id?card=stock', state: { catalogSearch: '?q=abc&view=table' }, role: 'buyer', current: '库存', links: [
    ['产品档案', '/products?q=abc&view=table'], ['产品详情', '/products/id'],
  ] },
  { path: '/products/id?card=stock&view=showcase', role: 'buyer', current: '库存', links: [
    ['产品档案', '/products'], ['产品详情', '/products/id?view=showcase'],
  ] },
  { path: '/imports/id?historyStatus=committed&finishedPage=3', role: 'buyer', current: '导入批次', links: [
    ['数据接入', '/imports?historyStatus=committed'],
  ] },
  { path: '/imports/id?historyStatus=committed&finishedPage=3', role: 'admin', current: '导入批次', links: [
    ['数据接入', '/imports?historyStatus=committed'],
  ] },
  { path: '/reports/id', role: 'lead', current: '周报详情', links: [] },
  { path: '/settings?entity=orders', role: 'admin', current: '审计', links: [['系统设置', '/settings']] },
  { path: '/parties/id', role: 'buyer', current: '主体详情', links: [] },
])('%s 的每级面包屑可点击并保留适用筛选', async ({ path, role, state, current, links }) => {
  const html = await render({ path, state }, [role]);
  const nav = html.match(/<nav[^>]*aria-label="当前位置"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
  const anchors = [...nav.matchAll(/<a[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/gs)];
  expect(anchors.map(([, href, label]) => [label, href?.replaceAll('&amp;', '&')])).toEqual([...links, [current, path]]);
  expect(nav.match(/aria-current="page"/g)).toHaveLength(1);
});

it('导入范围尚未核实时，订单详情不把订单查询指向未筛选的列表', async () => {
  const html = await render({
    path: '/lines/id?importBatchId=batch-a',
    state: { lineDeskSearch: 'importBatchId=batch-a&page=2' },
  }, ['buyer']);
  const breadcrumb = html.match(/<nav[^>]*aria-label="当前位置"[^>]*>(.*?)<\/nav>/s)?.[1] ?? '';
  expect(breadcrumb).toMatch(/<span[^>]*aria-disabled="true"[^>]*>订单查询<\/span>/);
  expect(breadcrumb).not.toMatch(/<a[^>]*>订单查询<\/a>/);
});

it('负责人可直接查看和打印历史周报，管理层无设置权限', async () => {
  expect(await render('/settings', ['manager'])).toContain('这个角色看不到这页。');
  expect(await render('/reports/r1', ['lead'])).toContain('>周报详情</h1>');
  const printed = await render('/reports/r1/print', ['lead']);
  expect(printed).toContain('class="report-print"');
  expect(printed).not.toContain('aria-label="管理视图"');
  expect(printed).not.toContain('aria-label="管理看板"');
});

async function render(input: string | { readonly path: string; readonly state: unknown }, roles: readonly Role[]): Promise<string> {
  const react = requireWeb('react');
  const server = requireWeb('react-dom/server');
  const router = requireWeb('react-router');
  if (!isCreator(react) || !isRenderer(server) || !isRouter(router)) throw new Error('web 渲染模块不齐');
  const page = react.createElement(AppRoutes, {
    user: { id: entityId('user-1'), name: '用户', roles },
  });
  const address = typeof input === 'string' ? undefined : new URL(input.path, 'https://workbench.invalid');
  const entry = typeof input === 'string' || address === undefined ? input : { pathname: address.pathname, search: address.search, hash: address.hash, state: input.state };
  const stream = await server.renderToReadableStream(react.createElement(router.MemoryRouter, { initialEntries: [entry], children: page }));
  await stream.allReady;
  return text(stream);
}

function mainNavigation(html: string): string {
  return html.match(/<nav[^>]*aria-label="主导航"[^>]*>.*?<\/nav>/s)?.[0] ?? '';
}

function isCreator(value: unknown): value is { createElement: (type: unknown, props: unknown) => unknown } {
  return isRecord(value) && typeof value.createElement === 'function';
}

function isRenderer(value: unknown): value is { renderToReadableStream: (node: unknown) => Promise<ReadableStream & { allReady: Promise<void> }> } {
  return isRecord(value) && typeof value.renderToReadableStream === 'function';
}

function isRouter(value: unknown): value is { MemoryRouter: unknown } {
  return isRecord(value) && 'MemoryRouter' in value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
