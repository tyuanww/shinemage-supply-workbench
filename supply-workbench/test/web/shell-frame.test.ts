import { createRequire } from 'node:module';
import { Window } from 'happy-dom';
import { NAV_ROUTES } from '../../apps/web/src/app/page-manifest.js';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { Role } from '../../packages/domain/src/index.js';
import { Shell } from '../../apps/web/src/app/Shell.js';
import { ShellSidebar, ShellTop } from '../../apps/web/src/app/shell-frame.js';
import { shellView, type NavRow, type ShellView } from '../../apps/web/src/features/shell/index.js';
import { initialFrame, shellChrome, type ShellChrome } from '../../apps/web/src/features/shell/model/chrome.js';
import { shellQuery, useShellViewport } from '../../apps/web/src/features/shell/use-viewport.js';
import { LineDetailPage } from '../../apps/web/src/pages/lines/detail/LineDetailPage.js';
import { LineDetailNavigationProvider } from '../../apps/web/src/pages/lines/detail/desk-navigation.js';
import { LineListPage } from '../../apps/web/src/pages/lines/list/LineListPage.js';
import { LoginPage } from '../../apps/web/src/pages/login/LoginPage.js';
import { ReportPrintPage } from '../../apps/web/src/pages/reports/ReportPages.js';
import { TodayPage } from '../../apps/web/src/pages/today/TodayPage.js';

const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const react = requireWeb('react');
const server = requireWeb('react-dom/server');
const router = requireWeb('react-router');
const rows: readonly NavRow[] = [
  { to: '/progress', label: '管理店铺', matchPaths: ['/progress'], badge: { kind: 'none' } },
  { to: '/lines', label: '跟进中心', matchPaths: ['/lines'], badge: { kind: 'count', value: 7 } },
];

describe('视口探针', () => {
  it('1279 且 768 是收起的平板侧栏', () => {
    installMedia([shellQuery.max1279, shellQuery.atLeast768]);
    expect(textOf(h(ViewportProbe, null))).toBe('tablet 16 sider collapsed');
  });

  it('两条查询都不中是抽屉', () => {
    installMedia([]);
    expect(textOf(h(ViewportProbe, null))).toBe('phone 16 drawer closed');
  });

  it('1440 宽屏默认展开', () => {
    installMedia([shellQuery.min1440, shellQuery.atLeast768]);
    expect(textOf(h(ViewportProbe, null))).toBe('wide 24 sider expanded');
  });
});

describe('壳标记', () => {
  it('1279 的壳保留主导航和展开侧栏按钮', () => {
    installMedia([shellQuery.max1279, shellQuery.atLeast768]);
    const html = inRouter(h(Shell, { view: buyerView() }));
    expect(html).toMatch(/<nav[^>]*aria-label="主导航"/u);
    expect(html).toContain('aria-label="展开侧栏"');
  });

  it('收起的侧栏为图标链接提供名称', () => {
    const html = inRouter(sidebar(true, rows));
    const stores = anchor(html, '/progress');
    const followUp = anchor(html, '/lines');
    expect(stores).toContain('aria-label="管理店铺"');
    expect(stores).toContain('<svg');
    expect(followUp).toContain('aria-label="跟进中心"');
    expect(followUp).toContain('<svg');
  });

  it('展开的侧栏在链接里写出名称', () => {
    const html = inRouter(sidebar(false, rows));
    expect(anchor(html, '/lines')).toContain('跟进中心');
    expect(anchor(html, '/progress')).toContain('管理店铺');
  });

  it.each([
    { pathname: '/today', group: '采购履约', label: '待处理', href: '/today' },
    { pathname: '/today?view=arrivals&group=owner', group: '采购履约', label: '待处理', href: '/today' },
    { pathname: '/today?view=risk&store=yiling', group: '采购履约', label: '待处理', href: '/today' },
    { pathname: '/lines', group: '采购履约', label: '订单查询', href: '/lines' },
    { pathname: '/lines?lens=delivery&store=dafuyan', group: '采购履约', label: '按店铺交付', href: '/lines?lens=delivery' },
    { pathname: '/lines?lens=delivery&importBatchId=0199f0a0-0000-7000-8000-000000000001', group: '采购履约', label: '订单查询', href: '/lines' },
    { pathname: '/progress', group: '采购履约', label: '订单与任务排期', href: '/progress/schedule' },
    { pathname: '/progress?view=development', group: null, label: '新品开发', href: '/progress/development' },
    { pathname: '/progress/schedule?planScope=development', group: null, label: '新品开发', href: '/progress/development' },
    { pathname: '/progress/development?planScope=all', group: '采购履约', label: '订单与任务排期', href: '/progress/schedule' },
    { pathname: '/products?view=card', group: '产品档案', label: '橱窗', href: '/products?view=showcase' },
  ])('侧栏为 $pathname 标记 $group / $label', ({ pathname, group, label, href }) => {
    for (const isCollapsed of [false, true]) {
      const html = atPath({ pathname, pattern: '*', element: sidebar(isCollapsed, buyerView().nav) });
      const current = anchor(html, href);
      expect(current).toContain(`aria-label="${label}"`);
      expect(current).toContain('aria-current="page"');
      expect(html.includes('aria-label="返回主导航"')).toBe(group !== null);
      if (group !== null && !isCollapsed) expect(html).toContain(`>${group}</span>`);
    }
  });

  it('兼容地址的有效新品范围保留店铺，选中主导航的新品开发', () => {
    const pathname = '/progress/schedule?planScope=development&store=dafuyan&scale=day&from=2026-11-27&planDisplay=list&scheduleLine=synthetic-order';
    const html = atPath({ pathname, pattern: '*', element: sidebar(false, buyerView().nav) });
    const development = anchor(html, '/progress/development?store=dafuyan');
    expect(development).toContain('aria-label="新品开发"');
    expect(development).toContain('aria-current');
    expect(development).not.toContain('scheduleLine');
  });

  it.each([
    { roles: ['buyer'] satisfies Role[], count: 7, shown: '7', range: '本人' },
    { roles: ['admin'] satisfies Role[], count: 12, shown: '12', range: '全范围' },
    { roles: ['buyer', 'lead'] satisfies Role[], count: 123, shown: '123', range: '全范围' },
    { roles: ['manager'] satisfies Role[], count: 1000, shown: '999+', range: '全范围' },
  ])('采购履约展开时显示 $shown，收起时仍保留 $range 计数说明', ({ roles, count, shown, range }) => {
    const nav = shellView({
      user: { name: '测试用户', roles },
      queue: { kind: 'unknown' },
      today: { kind: 'complete', severities: Array.from({ length: count }, () => 2) },
      procurementDate: null,
      navRoutes: NAV_ROUTES,
    }).nav;
    const window = new Window();
    const document = window.document;
    onTestFinished(() => window.happyDOM.close());
    for (const isCollapsed of [false, true]) {
      document.body.innerHTML = inRouter(sidebar(isCollapsed, nav));
      const trigger = document.querySelector('button[aria-label="采购履约"]');
      if (trigger === null) throw new Error('缺少采购履约按钮');
      const description = document.getElementById(trigger.getAttribute('aria-describedby') ?? '');
      if (description === null) throw new Error('缺少今日事项计数说明');
      expect(description.textContent).toBe(`${range}需关注 ${count} 项`);
      expect(description.hasAttribute('hidden')).toBe(true);
      description.remove();
      if (!isCollapsed) {
        expect(trigger.textContent).toContain(shown);
        expect(trigger.textContent).toContain(`${range}需关注`);
      }
    }
  });

  it.each([
    { platform: 'MacIntel', shortcut: '⌘K', ariaKeys: 'Meta+K' },
    { platform: 'Win32', shortcut: 'Ctrl+K', ariaKeys: 'Control+K' },
  ])('顶栏吸顶，搜索按钮显示并声明 $platform 的快捷键', ({ platform, shortcut, ariaKeys }) => {
    vi.stubGlobal('navigator', { platform });
    onTestFinished(() => { vi.unstubAllGlobals(); });
    const html = inRouter(h(ShellTop, {
      brandTo: '/',
      onSearch: () => undefined,
      contentInset: 24,
      menuButton: null,
      startContent: '今日事项 / 个人工作台',
    }));
    expect(html).toMatch(/z-index:10(?!\d)/);
    expect(html).toContain('position:sticky');
    expect(html).toMatch(/top:0(?!\d)/);
    expect(html).toContain('今日事项 / 个人工作台');
    expect(html).not.toContain('开发登录');
    const searchButton = html.match(/<button\b[^>]*aria-label="搜索单号、品名、供应商"[^>]*>.*?<\/button>/)?.[0];
    expect(searchButton).toContain(`aria-keyshortcuts="${ariaKeys}"`);
    expect(searchButton?.match(/<kbd[^>]*aria-hidden="true"[^>]*>([^<]*)<\/kbd>/)?.[1]).toBe(shortcut);
    expect(html).not.toContain('搜索 单号 / 品名 / 编码');
  });

  it('内容区自成层叠上下文，表头再 sticky 也盖不住顶栏', () => {
    installMedia([shellQuery.min1440, shellQuery.atLeast768]);
    const html = inRouter(h(Shell, { view: buyerView() }));
    expect(html).toContain('isolation:isolate');
  });

  it('手机只给 44 的菜单按钮，没有常驻侧栏，也不挤产品名', () => {
    installMedia([]);
    const html = inRouter(h(Shell, { view: buyerView() }));
    expect(html).toContain('aria-label="打开菜单"');
    expect(html).toContain('44px');
    expect(html).toContain('grid-template-columns:auto minmax(0, 1fr) auto');
    expect(html).not.toContain('SHINEMAGE 供应链工作台');
    expect(html).not.toMatch(/<nav[^>]*aria-label="主导航"/u);
  });
});

describe('页标题', () => {
  it('按店铺交付保留跟进中心的语义标题，标题行不占版面', () => {
    const html = atPath({ pathname: '/lines?lens=delivery', pattern: '*', element: h(LineListPage, null) });
    expect(headingCount(html)).toBe(1);
    expect(html).toContain('shell-page');
    expect(html).toMatch(/<h1[^>]*clip-path:inset\(50%\)[^>]*>跟进中心<\/h1>/);
  });

  it('登录保留一级标题，不进壳页面', () => {
    const html = inRouter(h(LoginPage, null));
    expect(headingCount(html)).toBe(1);
    expect(html).not.toContain('shell-page');
  });

  it('今日和打印页有标题，不进壳页面', () => {
    const today = inRouter(h(TodayPage, null));
    const printed = inRouter(h(ReportPrintPage, null));
    expect(headingCount(today)).toBe(1);
    expect(today).toContain('>个人工作台<');
    expect(today).not.toContain('shell-page');
    expect(headingCount(printed)).toBe(1);
    expect(printed).toContain('>周报<');
    expect(printed).not.toContain('shell-page');
  });

  it('手机顶栏保留菜单，品牌只显示图形', () => {
    const html = inRouter(h(ShellTop, {
      brandTo: '/home',
      onSearch: () => undefined,
      contentInset: 16,
      startContent: null,
      menuButton: { toggleName: '打开菜单', hitPx: 44, isOpen: false, onToggle: () => undefined },
    }));
    expect(html).toContain('aria-label="打开菜单"');
    expect(html).toContain('aria-label="颜色模式"');
    expect(html).toContain('aria-label="SHINE MAGE Supply"');
    expect(html).toContain('src="/brand-symbol.png"');
    expect(html).not.toContain('src="/brand-wordmark.png"');
    expect(html).not.toContain('采购订单总表');
    expect(html).not.toContain('SHINEMAGE 供应链工作台');
    expect(html).toContain('grid-template-columns:auto minmax(0, 1fr) auto');
  });

  it('订单行详情加载时只有一个中性标题，不写路由 id', () => {
    const html = atPath({
      pathname: '/lines/internal-id', pattern: '/lines/:id',
      element: h(LineDetailNavigationProvider, { children: h(LineDetailPage, null) }),
    });
    expect(html).not.toContain('internal-id');
    expect(headingCount(html)).toBe(1);
    expect(html).toContain('>订单行<');
  });

  it('跟进中心首次进入是骨架，不再锁 480 高', () => {
    const html = inRouter(h(LineListPage, null));
    expect(html).not.toContain('max-height:480');
    expect(html).toContain('ant-skeleton');
  });
});

function ViewportProbe() {
  const viewport = useShellViewport();
  const chrome = shellChrome(initialFrame(viewport));
  const fold = chrome.kind === 'sider' ? (chrome.isCollapsed ? 'collapsed' : 'expanded') : 'closed';
  return h('span', { children: `${viewport.band} ${viewport.contentInset} ${chrome.kind} ${fold}` });
}

function buyerView(): ShellView {
  return shellView({
    user: { name: '用户', roles: ['buyer'] },
    queue: { kind: 'unknown' },
    today: { kind: 'pending' },
    procurementDate: null,
    navRoutes: NAV_ROUTES,
  });
}

function sidebar(isCollapsed: boolean, nav: readonly NavRow[]): unknown {
  return h(ShellSidebar, { chrome: sider(isCollapsed), nav, account: buyerView().account, brandTo: '/',
    onToggle: () => undefined, onClose: () => undefined });
}

function sider(isCollapsed: boolean): Extract<ShellChrome, { readonly kind: 'sider' }> {
  const frame = isCollapsed ? initialFrame({ band: 'tablet', contentInset: 16, isNarrow: false }) : initialFrame({ band: 'wide', contentInset: 24, isNarrow: false });
  const chrome = shellChrome(frame);
  if (chrome.kind !== 'sider') throw new Error('不是侧栏');
  return chrome;
}

function installMedia(queries: readonly string[]): void {
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    writable: true,
    value(query: string) {
      return {
        matches: queries.includes(query),
        addEventListener() {
          return undefined;
        },
        removeEventListener() {
          return undefined;
        },
      };
    },
  });
}

function inRouter(node: unknown): string {
  if (!isRouter(router)) throw new Error('web 渲染模块不齐');
  return markup(h(router.MemoryRouter, { children: node }));
}

function atPath(input: { readonly pathname: string; readonly pattern: string; readonly element: unknown }): string {
  if (!isRouter(router)) throw new Error('web 渲染模块不齐');
  const route = h(router.Route, { path: input.pattern, element: input.element });
  const routes = h(router.Routes, { children: route });
  return markup(h(router.MemoryRouter, { initialEntries: [input.pathname], children: routes }));
}

function h(type: unknown, props: unknown): unknown {
  if (!isCreator(react)) throw new Error('web 渲染模块不齐');
  return react.createElement(type, props);
}

function markup(node: unknown): string {
  if (!isRenderer(server)) throw new Error('web 渲染模块不齐');
  const html = server.renderToStaticMarkup(node);
  if (typeof html !== 'string') throw new Error('没有渲染成字符串');
  return html;
}

function textOf(node: unknown): string {
  return markup(node).replace(/<[^>]+>/g, '');
}

function headingCount(html: string): number {
  return html.split('<h1').length - 1;
}

function anchor(html: string, href: string): string {
  const at = html.indexOf(`href="${href}"`);
  if (at < 0) throw new Error(`没有链接 ${href}`);
  const open = html.lastIndexOf('<a', at);
  const close = html.indexOf('</a>', at);
  if (open < 0 || close < 0) throw new Error(`链接不完整 ${href}`);
  return html.slice(open, close);
}

function isCreator(value: unknown): value is { createElement: (type: unknown, props: unknown) => unknown } {
  return isRecord(value) && typeof value.createElement === 'function';
}

function isRenderer(value: unknown): value is { renderToStaticMarkup: (node: unknown) => unknown } {
  return isRecord(value) && typeof value.renderToStaticMarkup === 'function';
}

function isRouter(value: unknown): value is { MemoryRouter: unknown; Routes: unknown; Route: unknown } {
  return isRecord(value) && 'MemoryRouter' in value && 'Routes' in value && 'Route' in value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
