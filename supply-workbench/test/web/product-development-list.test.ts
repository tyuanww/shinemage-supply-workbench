// @vitest-environment happy-dom
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProductDevelopmentNode, ProductDevelopmentProject } from '../../packages/contracts/src/index.js';
import { entityId, localDate } from '../../packages/domain/src/index.js';
import { DevelopmentWorkspace } from '../../apps/web/src/pages/progress/product-development-view.js';
import { act, button, click, element, installMatchMedia, memoryRouter, mount, resetDom, useHostSearch } from './party-preview-dom.js';

const today = localDate('2026-11-20');
const projectId = entityId('development-project');
const user = entityId('product-lead');
let mounted: ReturnType<typeof mount> | undefined;
const useNavigate = routerNavigate();

afterEach(async () => {
  await act(() => mounted?.unmount());
  mounted = undefined;
  resetDom();
});

it.each(['desktop', 'phone'] as const)('管理项目清单按正式 ID 打开同名项目，保留周期和负责人并返回焦点 %s', (viewport) => {
  if (viewport === 'phone') installPhoneMatchMedia();
  else installMatchMedia();
  const milestone = developmentNode({ title: '检查样品', from: '2026-11-21', to: '2026-11-23' });
  const first = project([milestone]);
  const second = { ...project([]), id: entityId('other-project'), store: 'yiling' as const, canManage: false };
  const search = 'developmentOverview=projects&developmentPeriod=month&developmentMonth=2026-11&developmentLead=product-lead&planSearch=合成项目';
  const open = vi.fn();
  function Workspace() {
    const [params, update] = useHostSearch();
    const projects = [first, second];
    return element(DevelopmentWorkspace, { data: { projects, businessDate: today, canCreateProject: false, users: [] },
      availableProjects: projects, store: 'all', params, update, open, closeDevelopment: vi.fn(), reload: vi.fn(), isManagement: true, isMine: false });
  }
  mounted = mount(memoryRouter(element(Workspace), `/progress/development?${search}`));
  const table = document.querySelector('table');
  expect(table?.textContent).toMatch(/达肤妍.*产品甲.*检查样品.*2026-11-23.*项目要求 2026-11-26.*项目预计 2026-11-27/s);
  expect(table?.textContent).toContain('译龄');
  click(button('检查样品'));
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'development', project: first, node: milestone }), expect.any(String));

  const chosen = [...document.querySelectorAll<HTMLAnchorElement>('table a')].find((link) =>
    new URL(link.href).searchParams.get('developmentProject') === second.id);
  if (chosen === undefined) throw new Error('没有译龄同名项目链接');
  expect(chosen.textContent).toBe('合成项目');
  click(chosen);
  expect(document.querySelector('h2')?.textContent).toBe('合成项目');
  expect(document.body.textContent).toContain('译龄 · 项目负责人 产品甲');
  expect(document.body.textContent).not.toContain('编辑项目进度');
  const back = projectBackLink();
  expect(Object.fromEntries(new URL(back.href).searchParams)).toEqual(Object.fromEntries(new URLSearchParams(search)));
  click(back);
  expect(document.activeElement?.id).toBe(chosen.id);
});

it.each(['页内返回', '浏览器后退', '更新详情条件后页内返回'])('桌面默认显示时间议题图，日期点和项目卡打开对应记录，%s后聚焦原卡', (backMode) => {
  installMatchMedia();
  const sample = developmentNode({ title: '确认包装', from: '2026-11-23', to: '2026-11-23' });
  const projects = [project([sample])];
  const open = vi.fn();
  function Workspace() {
    const navigate = useNavigate();
    const [params, update] = useHostSearch();
    const workspace = element(DevelopmentWorkspace, { data: { projects, businessDate: today, canCreateProject: false, users: [] },
      availableProjects: projects, store: 'all', params, update, open, closeDevelopment: vi.fn(), reload: vi.fn(), isManagement: true, isMine: false });
    return element('div', { children: [element('button', {
      key: 'history', type: 'button', onClick: () => navigate(-1), children: '模拟浏览器后退',
    }), element('button', {
      key: 'query', type: 'button', onClick: () => {
        const next = new URLSearchParams(params);
        next.set('developmentView', 'timeline');
        update(next);
      }, children: '仅更新详情条件',
    }), element('div', { key: 'workspace', children: workspace })] });
  }
  mounted = mount(memoryRouter(element(Workspace), '/progress/development'));
  expect(document.querySelector('h2')?.textContent).toBe('新品开发仪表盘');
  expect(document.querySelector('aside .dashboard-status-list')?.textContent).toBe('计划中1');
  expect(document.querySelectorAll('.dashboard-people li')).toHaveLength(1);
  const point = document.querySelector<HTMLButtonElement>('button.planning-point');
  if (!point) throw new Error('未显示单日项目要求');
  click(point);
  expect(open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ node: sample }), point.id);
  const card = document.querySelector<HTMLAnchorElement>('aside[aria-label="排期摘要"] [aria-label="项目速览"] a');
  if (!card) throw new Error('未显示当前项目');
  expect(card.closest('section')?.previousElementSibling?.textContent).toContain('开发节点状态');
  click(card);
  if (backMode === '更新详情条件后页内返回') click(button('仅更新详情条件'));
  click(backMode === '浏览器后退' ? button('模拟浏览器后退') : projectBackLink());
  expect(document.activeElement?.id).toBe(card.id);
});

function projectBackLink() {
  const back = [...document.querySelectorAll('a')].find((link) => link.textContent?.trim() === '返回项目');
  if (back === undefined) throw new Error('没有返回项目入口');
  return back;
}

function routerNavigate() {
  const requireWeb = createRequire(join(process.cwd(), 'apps/web/package.json'));
  const router: unknown = requireWeb('react-router');
  if (typeof router !== 'object' || router === null || !('useNavigate' in router)) throw new Error('没有浏览器历史导航');
  const { useNavigate: getNavigate } = router;
  if (typeof getNavigate !== 'function') throw new Error('没有浏览器历史导航');
  return (): ((delta: number) => void) => {
    const navigate: unknown = getNavigate();
    if (typeof navigate !== 'function') throw new Error('没有浏览器历史导航');
    return (delta) => { Reflect.apply(navigate, undefined, [delta]); };
  };
}

it('桌面我的项目按项目要求日排列，原表日期待核对的项目保留在末尾', () => {
  installMatchMedia();
  const base = project([]);
  const projects = ['2026-12-10', undefined, '2026-12-01'].map((date, index) => ({
    ...base, id: entityId(`project-${index}`), title: `新品 ${index}`,
    progress: { confirmedStage: null, requirement: date === undefined ? { raw: '月底' } : { raw: date, date: localDate(date) } },
  }));
  function Workspace() {
    const [params, update] = useHostSearch();
    return element(DevelopmentWorkspace, { data: { projects, businessDate: today, canCreateProject: false, users: [] },
      availableProjects: projects, store: 'all', params, update, open: vi.fn(), closeDevelopment: vi.fn(), reload: vi.fn(), isManagement: false, isMine: true });
  }
  mounted = mount(memoryRouter(element(Workspace), '/progress/development?developmentSort=requirement'));
  expect([...document.querySelectorAll('table a')].map((link) => link.textContent)).toEqual(['新品 2', '新品 0', '新品 1']);
  expect(document.querySelector('table tbody tr:last-child')?.textContent).toContain('待核对原表');
});

function installPhoneMatchMedia() {
  installMatchMedia();
  const original = window.matchMedia;
  vi.stubGlobal('matchMedia', (query: string) => ({ ...original(query), matches: query.includes('max-width') }));
}

function project(nodes: readonly ProductDevelopmentNode[]): ProductDevelopmentProject {
  return {
    id: projectId, title: '合成项目', store: 'dafuyan', productLeadUserId: user, productLeadName: '产品甲', createdBy: user,
    createdAt: '2026-11-01T00:00:00Z', canManage: true, nodes: [...nodes],
    progress: {
      confirmedStage: null,
      requirement: { raw: '项目需求', date: localDate('2026-11-26') },
      forecast: { raw: '预计完工', date: localDate('2026-11-27') },
    },
  };
}

function developmentNode({ title, from, to }: { readonly title: string; readonly from: string; readonly to: string }): ProductDevelopmentNode {
  return {
    id: entityId(title), projectId, title, plannedStart: localDate(from), plannedEnd: localDate(to), daysUntilRequired: 3,
    destination: 'finished_to_warehouse', status: 'planned', ownerUserId: user, ownerName: '产品甲',
    buyerUserId: null, buyerName: null, version: 1, canReply: false, latestReply: null, replies: [], formalLink: null, batches: [],
  };
}
