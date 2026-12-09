import { expect, it } from 'vitest';
import { NAV_ROUTES, PAGE_MANIFEST } from '../../apps/web/src/app/page-manifest.js';

it('页面清单和导航从同一份清单派生', () => {
  expect(NAV_ROUTES.map((route) => route.to)).toEqual(['/home', '/today', '/progress', '/lines', '/dashboard', '/progress/development', '/products', '/imports']);
  expect(NAV_ROUTES.map((route) => route.label)).toEqual(['首页', '今日事项', '订单与任务排期', '跟进中心', '管理看板', '新品开发', '产品档案', '数据接入']);
  expect(NAV_ROUTES.map((route) => route.gate)).toEqual(['oversight', 'always', 'always', 'always', 'oversight', 'always', 'always', 'imports']);
  const planning = NAV_ROUTES.find((route) => route.to === '/progress');
  expect(planning?.matchPaths).toEqual(['/progress', '/progress/schedule']);
  expect(NAV_ROUTES.find((route) => route.to === '/progress/development')?.matchPaths).toEqual(['/progress/development']);
  const dashboard = NAV_ROUTES.find((route) => route.to === '/dashboard');
  expect(dashboard?.matchPaths).toEqual(['/dashboard', '/members']);
  expect(dashboard?.destinations).toBeUndefined();
  expect(NAV_ROUTES.find((route) => route.to === '/imports')?.matchPaths).toEqual(['/imports', '/imports/:id', '/master']);
  expect(PAGE_MANIFEST.find((entry) => entry.path === '/master')).toMatchObject({ nav: null, gate: 'review', menuParent: '/imports' });
  expect(PAGE_MANIFEST.find((entry) => entry.path === '/settings')).toMatchObject({ nav: null, gate: 'admin' });
});

it('每个页面清单项都有自己的组件，路由路径不重复', () => {
  for (const entry of PAGE_MANIFEST) expect(entry.element, entry.path).toBeTruthy();
  expect(new Set(PAGE_MANIFEST.map((entry) => entry.path)).size).toBe(PAGE_MANIFEST.length);
});
