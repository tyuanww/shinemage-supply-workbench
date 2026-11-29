// @vitest-environment happy-dom
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type { ProductOverview, ProductVersionDetail, ProductVersionSummary } from '../../packages/contracts/src/index.js';
import { ProductVersionHistory } from '../../apps/web/src/pages/products/ProductVersionHistory.js';
import { ActorRoles } from '../../apps/web/src/shared/actor.js';
import { act, button, calls, click, element, fulfill, installFetch, installMatchMedia, mount, resetDom, textOf, waitFor } from './party-preview-dom.js';

const path = '/api/v1/products/a/versions';
const changedName = '配方试制样品';
const originalName = '原档样品';
const noStock: ProductOverview['cards']['stock'] = { kind: 'missing', reason: 'no_matching_record', nextStep: null };
let mounted: ReturnType<typeof mount> | undefined;

afterEach(async () => {
  await act(() => mounted?.unmount());
  mounted = undefined;
  resetDom();
});

it('只读用户可分页并对比历史字段和包装，不显示恢复操作', async () => {
  showHistory('buyer');
  respondHistory([summary(3)], { nextBefore: 3 });
  await waitFor(() => textOf('.dossier-version-timeline').includes('第 3 版'));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(hasRequest(`${path}/3`)).toBe(false);
  click(button('加载更多版本'));
  await waitFor(() => hasRequest(`${path}?before=3`));
  respondHistory([summary(2), summary(1)], { query: '?before=3' });
  await waitFor(() => textOf('.dossier-version-timeline').includes('第 1 版'));
  expect(document.activeElement).toBe(button('对比第2版'));
  const comparisonTrigger = button('对比第1版');
  click(comparisonTrigger);
  await respondComparison(1, 3);
  expect(textOf('.dossier-version-fields')).toContain(originalName);
  expect(textOf('.dossier-version-fields')).toContain(changedName);
  expect(textOf('.dossier-version-changes')).toContain('共 2 项不同');
  expect(document.querySelector('img[alt="第 1 版外包装第 1 张"]')?.getAttribute('src')).toBe(`${path}/1/images/old`);
  expect(textOf('.dossier-version-comparison')).not.toContain('恢复为新版本');
  await waitFor(() => document.activeElement === document.querySelector('.dossier-version-comparison h2'));
  click(button('关闭版本对比'));
  await waitFor(() => document.activeElement === comparisonTrigger);
});

it('时间线摘要来自相邻档案快照，库存摘要沿用来源行和已计算数量', async () => {
  const onShowStock = vi.fn();
  showHistory('buyer', { onShowStock, stock: {
    kind: 'linked', rowCount: 2,
    total: { value: 12.5, provenance: { kind: 'system', rule: 'factory-stock', at: '2026-11-12T00:00:00.000Z' } },
  } });
  vi.stubGlobal('IntersectionObserver', undefined);
  respondHistory([{ ...summary(2), actorName: '档案维护员' }, summary(1)]);
  await waitFor(() => hasRequest(`${path}/1`) && hasRequest(`${path}/2`));
  respondSnapshot(snapshot(1, originalName));
  respondSnapshot(snapshot(2, changedName));
  await waitFor(() => textOf('.dossier-version-event').includes('变更了SKU 名称、外包装'));
  expect(textOf('.dossier-version-event')).toContain('第 2 版 · Excel 更新');
  expect(textOf('.dossier-version-event')).toContain('档案维护员');
  expect(document.querySelector('img[alt="外包装新增图片"]')?.getAttribute('src')).toBe(`${path}/2/images/new`);
  expect(document.querySelector('img[alt="外包装移出图片"]')?.getAttribute('src')).toBe(`${path}/1/images/old`);
  expect(textOf('.dossier-version-stock strong')).toBe('12.5');
  expect(textOf('.dossier-version-stock dl')).toContain('工厂表来源2 行');
  expect(textOf('.dossier-version-stock dl')).toContain('自有仓库存暂无数据来源');
  click(button('查看库存明细'));
  expect(onShowStock).toHaveBeenCalledOnce();
});

it('相邻时间线和对比抽屉共用快照，失败后只重读失败的版本', async () => {
  showHistory('buyer');
  vi.stubGlobal('IntersectionObserver', undefined);
  respondHistory([summary(3), summary(2), summary(1)]);
  await waitFor(() => hasRequest(`${path}/1`) && hasRequest(`${path}/2`) && hasRequest(`${path}/3`));

  const trigger = button('对比第2版');
  click(trigger);
  expect(calls.map(call => call.url).sort()).toEqual([`${path}/1`, `${path}/2`, `${path}/3`]);
  click(button('关闭版本对比'));
  await waitFor(() => document.activeElement === trigger);
  expect(calls.every(call => call.signal?.aborted !== true)).toBe(true);

  respondSnapshot(snapshot(1, originalName));
  respondSnapshot(snapshot(3, changedName));
  click(trigger);
  fulfill({ urlPart: `${path}/2`, status: 500, body: { error: { code: 'INTERNAL' } } });
  await waitFor(() => textOf('.dossier-version-comparison').includes('快照没有读出来'));
  click(button('重试'));
  expect(calls.map(call => call.url)).toEqual([`${path}/2`]);
  respondSnapshot(snapshot(2, originalName));
  await waitFor(() => textOf('.dossier-version-fields').includes(changedName));

  click(button('关闭版本对比'));
  await waitFor(() => document.activeElement === trigger);
  click(trigger);
  await waitFor(() => textOf('.dossier-version-fields').includes(originalName));
  expect(calls).toEqual([]);
});

type HistoryScope = { readonly path: string; readonly userId: string; readonly role: Parameters<typeof ActorRoles>[0]['roles'][number] };

it.each([
  { scope: '产品', next: { path: '/api/v1/products/b/versions', userId: 'user-a', role: 'buyer' } },
  { scope: '账户', next: { path, userId: 'user-b', role: 'buyer' } },
  { scope: '角色', next: { path, userId: 'user-a', role: 'reviewer' } },
] satisfies { readonly scope: string; readonly next: HistoryScope }[])('切换 $scope 后重新读取历史，丢弃前一个范围的快照和晚响应', async ({ next }) => {
  installFetch();
  installMatchMedia();
  vi.stubGlobal('IntersectionObserver', undefined);
  const requireWeb = createRequire(join(process.cwd(), 'apps/web/package.json'));
  const react: unknown = requireWeb('react');
  if (typeof react !== 'object' || react === null || !('StrictMode' in react)) throw new Error('缺少 React StrictMode');
  const history = ({ path, userId, role }: HistoryScope) => element(react.StrictMode, { children:
    element(ActorRoles, { userId, roles: [role], children: element(ProductVersionHistory, {
      path, stock: noStock, onShowStock: () => {}, onRestored: () => {},
    }) }),
  });
  mounted = mount(history({ path, userId: 'user-a', role: 'buyer' }));
  respondHistory([summary(2), summary(1)]);
  await waitFor(() => hasRequest(`${path}/1`) && hasRequest(`${path}/2`));
  const pending = calls.filter(call => call.url === `${path}/2`);
  expect(pending).toHaveLength(1);
  respondSnapshot(snapshot(1, '旧范围档案'));
  await act(async () => { mounted?.render(history(next)); });

  expect(pending[0]?.signal?.aborted).toBe(true);
  expect(document.querySelector('.dossier-version-timeline')).toBeNull();
  pending[0]?.resolve(Response.json(snapshot(2, '晚到的旧范围档案')));
  fulfill({ urlPart: next.path, status: 200, body: { items: [summary(2), summary(1)], nextBefore: null } });
  await waitFor(() => hasRequest(`${next.path}/1`) && hasRequest(`${next.path}/2`));
  click(button('对比第1版'));
  fulfill({ urlPart: `${next.path}/1`, status: 200, body: snapshot(1, originalName) });
  fulfill({ urlPart: `${next.path}/2`, status: 200, body: snapshot(2, changedName) });
  await waitFor(() => textOf('.dossier-version-fields').includes(changedName));
  expect(textOf('.dossier-version-fields')).toContain(originalName);
  expect(textOf('.dossier-version-fields')).not.toContain('旧范围档案');
});

it('恢复确认以比对过的版本为前置条件，冲突后先回读再允许重试', async () => {
  const onRestored = vi.fn();
  showHistory('reviewer', { onRestored });
  await openFirstVersion();
  const requests = captureWrites();

  click(button('恢复为新版本'));
  await waitFor(() => [...document.querySelectorAll('[role="dialog"]')].some(node => node.textContent?.includes('恢复第 1 版？')));
  click(button('取消'));
  expect(requests).toEqual([]);
  click(button('恢复为新版本'));
  click(button('确认恢复'));
  expect(requests).toEqual([{ expectedVersion: 2 }]);
  fulfill({ urlPart: `${path}/1/restore`, status: 409, body: { error: { code: 'STATE_CONFLICT', details: { state: 'stale_product_version' } } } });
  await waitFor(() => textOf('.dossier-version-comparison').includes('档案已有新版本'));
  expect(requests).toHaveLength(1);
  respondHistory([summary(3), summary(2), summary(1)]);
  await waitFor(() => hasRequest(`${path}/3`));
  expect(hasRequest(`${path}/1`)).toBe(false);
  respondSnapshot(snapshot(3, changedName));
  await waitFor(() => textOf('.dossier-version-fields').includes(changedName));
  click(button('恢复为新版本'));
  click(button('确认恢复'));
  expect(requests).toEqual([{ expectedVersion: 2 }, { expectedVersion: 3 }]);
  fulfill({ urlPart: `${path}/1/restore`, status: 200, body: { version: 4 } });
  await waitFor(() => textOf('.dossier-version-history').includes('已恢复为第 4 版'));
  respondHistory([{ ...summary(4), source: 'restore', restoredFrom: 1 }, summary(3), summary(2), summary(1)]);
  await waitFor(() => document.activeElement === document.querySelector('.dossier-version-history-heading h2'));
  await waitFor(() => textOf('.dossier-version-timeline').includes('来自第 1 版'));
  click(button('查看当前版本'));
  await waitFor(() => hasRequest(`${path}/4`));
  respondSnapshot(snapshot(4, originalName));
  await waitFor(() => textOf('.dossier-version-fields').includes(originalName));
  expect(textOf('.dossier-version-comparison h2')).toBe('版本快照');
  expect(onRestored).toHaveBeenCalledTimes(2);
});

it('相同档案快照不提供恢复操作', async () => {
  showHistory('admin');
  respondHistory([summary(2), summary(1)]);
  await waitFor(() => textOf('.dossier-version-timeline').includes('第 1 版'));
  click(button('对比第1版'));
  await waitFor(() => hasRequest(`${path}/1`) && hasRequest(`${path}/2`));
  const same = snapshot(2, changedName);
  respondSnapshot(same);
  respondSnapshot({ ...summary(1), snapshot: same.snapshot });
  await waitFor(() => textOf('.dossier-version-changes').includes('一致，无需恢复'));
  expect(textOf('.dossier-version-comparison')).not.toContain('恢复为新版本');
});

function showHistory(role: 'buyer' | 'reviewer' | 'admin', {
  onRestored = () => {}, onShowStock = () => {}, stock = noStock,
}: { readonly onRestored?: () => void; readonly onShowStock?: () => void; readonly stock?: ProductOverview['cards']['stock'] } = {}) {
  installFetch();
  installMatchMedia();
  mounted = mount(element(ActorRoles, { roles: [role], children: element(ProductVersionHistory, { path, stock, onShowStock, onRestored }) }));
}

async function openFirstVersion() {
  respondHistory([summary(2), summary(1)]);
  await waitFor(() => textOf('.dossier-version-timeline').includes('第 1 版'));
  click(button('对比第1版'));
  await respondComparison(1, 2);
}

async function respondComparison(selected: number, current: number) {
  await waitFor(() => hasRequest(`${path}/${selected}`) && hasRequest(`${path}/${current}`));
  respondSnapshot(snapshot(selected, originalName));
  respondSnapshot(snapshot(current, changedName));
  await waitFor(() => textOf('.dossier-version-fields').includes(changedName));
}

function captureWrites() {
  const requests: unknown[] = [];
  const fetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' && typeof init.body === 'string') requests.push(JSON.parse(init.body));
    return fetch(input, init);
  });
  return requests;
}

function respondHistory(items: readonly ProductVersionSummary[], { nextBefore = null, query = '' }: {
  readonly nextBefore?: number | null;
  readonly query?: string;
} = {}) {
  fulfill({ urlPart: `${path}${query}`, status: 200, body: { items, nextBefore } });
}

function respondSnapshot(version: ProductVersionDetail) {
  fulfill({ urlPart: `${path}/${version.version}`, status: 200, body: version });
}

function hasRequest(url: string) {
  return calls.some(call => call.url === url && call.signal?.aborted !== true);
}

function summary(version: number): ProductVersionSummary {
  return { version, createdAt: '2026-11-12T00:00:00.000Z', actorName: null, source: version === 1 ? 'baseline' : 'excel', restoredFrom: null };
}

function snapshot(version: number, skuName: string): ProductVersionDetail {
  return {
    ...summary(version),
    snapshot: {
      skuName, barcodeRaw: '69701', filingName: null, filingNo: null, productLine: '合成样品线',
      netContent: null, casePack: null, outerSize: null,
      images: [{ id: skuName === originalName ? 'old' : 'new', slot: 'outer', order: 0 }],
    },
  };
}
