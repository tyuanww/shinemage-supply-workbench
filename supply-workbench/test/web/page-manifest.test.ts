import { expect, it } from 'vitest';
import { NAV_ROUTES, PAGE_MANIFEST } from '../../apps/web/src/app/page-manifest.js';

it('页面清单和导航从同一份清单派生', () => {
  expect(NAV_ROUTES.map((route) => route.to)).toEqual(['/home', '/today', '/progress', '/lines', '/dashboard', '/members', '/products', '/imports']);
  expect(NAV_ROUTES.map((route) => route.label)).toEqual(['首页', '今日事项', '计划与新品', '跟进中心', '管理看板', '成员', '产品档案', '导入与审核']);
  expect(NAV_ROUTES.map((route) => route.gate)).toEqual(['oversight', 'always', 'always', 'always', 'oversight', 'oversight', 'always', 'imports']);
  const planning = NAV_ROUTES.find((route) => route.to === '/progress');
  expect(planning?.matchPaths).toEqual(['/progress', '/progress/schedule', '/progress/development']);
  expect(planning?.destinations?.map(({ label }) => label)).toEqual(['订单与任务排期', '新品开发']);
  const dashboard = NAV_ROUTES.find((route) => route.to === '/dashboard');
  expect(dashboard?.matchPaths).toEqual(['/dashboard']);
  expect(dashboard?.destinations?.map(({ label, to }) => [label, to])).toEqual([
    ['卡点', '/dashboard'],
    ['供应商表现', '/dashboard?view=suppliers'],
    ['采购负荷', '/dashboard?view=buyers'],
    ['排期任务进度', '/progress/schedule?lens=risk'],
  ]);
  expect(NAV_ROUTES.find((route) => route.to === '/imports')?.matchPaths).toEqual(['/imports', '/imports/:id', '/master']);
  expect(PAGE_MANIFEST.find((entry) => entry.path === '/settings')).toMatchObject({ nav: null, gate: 'admin' });
});

it('每个页面清单项都有自己的组件，路由路径不重复', () => {
  for (const entry of PAGE_MANIFEST) expect(entry.element, entry.path).toBeTruthy();
  expect(new Set(PAGE_MANIFEST.map((entry) => entry.path)).size).toBe(PAGE_MANIFEST.length);
});
