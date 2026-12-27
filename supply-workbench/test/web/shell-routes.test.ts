// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AppRoutes } from '../../apps/web/src/app/routes.js';
import { emptyReads } from '../../apps/web/src/shared/api/reads.js';
import { entityId, type Role } from '../../packages/domain/src/index.js';
import { act, calls, click, element, fulfill, installFetch, installMatchMedia, memoryRouter, mount, resetDom, waitFor } from './party-preview-dom.js';
import { antdApp } from './today-workspace-fixture.js';

const freshness = '/api/v1/meta/freshness';
const badge = '/api/v1/today/badge';
const current = 'nav[aria-label="当前位置"] [aria-current="page"]';

beforeEach(() => {
  emptyReads();
  installMatchMedia();
  installFetch();
});

afterEach(() => {
  resetDom();
  emptyReads();
});

it.each(['/', '/login'])('已登录采购员从 %s 进入今日，随后切换页面更新数据截止', async (address) => {
  const root = open(address, ['buyer']);
  try {
    await waitFor(() => currentPath() === '/today');
    expect(freshnessReads()).toHaveLength(1);
    await refreshDate('2026-11-28');
    expect(calls.filter(({ url }) => url === badge)).toHaveLength(1);
    await act(async () => { fulfill({ urlPart: badge, status: 200, body: { scope: 'mine', urgent: 0 } }); });

    const followUp = document.querySelector('a[href="/lines"]');
    if (!(followUp instanceof HTMLAnchorElement)) throw new Error('没有跟进中心入口');
    click(followUp);
    await waitFor(() => currentPath() === '/lines');
    expect(freshnessReads()).toHaveLength(1);
    expect(calls.filter(({ url }) => url === badge)).toHaveLength(0);
    await refreshDate('2026-11-29');
  } finally {
    await act(() => { root.unmount(); });
  }
});

it('首页等待审核队列，待审事项优先于管理层首页，到达后读取数据截止', async () => {
  const root = open('/', ['reviewer', 'manager']);
  try {
    expect(currentPath()).toBeNull();
    expect(freshnessReads()).toHaveLength(0);

    await act(async () => {
      fulfill({ urlPart: '/api/v1/master/review-queue/counts', status: 200, body: { aliases: 1, codes: 0, links: 0, multiName: 0 } });
      fulfill({ urlPart: '/api/v1/factory-reports/unlinked?pageSize=1', status: 200, body: { items: [], page: { page: 1, pageSize: 1, total: 0 } } });
    });
    await waitFor(() => currentPath() === '/master');
    expect(freshnessReads()).toHaveLength(1);
    expect(calls.filter(({ url }) => url.startsWith('/api/v1/today')).map(({ url }) => url)).toEqual([badge]);
    await act(async () => { fulfill({ urlPart: badge, status: 200, body: { scope: 'mine', urgent: 4 } }); });
    await waitFor(() => document.querySelector('.shell-nav-note')?.textContent === '本人需关注');
    expect(document.querySelector('.shell-nav-badge')?.textContent).toBe('4');
  } finally {
    await act(() => { root.unmount(); });
  }
});

it('无今日权限的账号打开壳层时不会请求角标', async () => {
  const root = open('/lines', []);
  try {
    await waitFor(() => currentPath() === '/lines');
    expect(calls.some(({ url }) => url.startsWith('/api/v1/today'))).toBe(false);
    expect(document.querySelector('.shell-nav-note')).toBeNull();
  } finally {
    await act(() => { root.unmount(); });
  }
});

function open(address: string, roles: readonly Role[]) {
  const page = element(AppRoutes, { user: { id: entityId('user-1'), name: '测试用户', roles } });
  return mount(memoryRouter(antdApp(page), address));
}

function currentPath(): string | null {
  return document.querySelector(current)?.getAttribute('href') ?? null;
}

function freshnessReads() {
  return calls.filter(({ url }) => url === freshness);
}

async function refreshDate(date: string): Promise<void> {
  await act(async () => {
    fulfill({ urlPart: freshness, status: 200, body: { sources: [], procurementUploadedAt: `${date}T10:00:00.000Z` } });
    await vi.dynamicImportSettled();
  });
  await waitFor(() => document.querySelector('.procurement-cutoff time')?.getAttribute('datetime') === date);
}
