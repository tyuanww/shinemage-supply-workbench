// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import type { DataSourcesResponse } from '../../packages/contracts/src/index.js';
import { entityId, localDate, type Role } from '../../packages/domain/src/index.js';
import { AppRoutes } from '../../apps/web/src/app/routes.js';
import { act, calls, click, element, fulfill, installFetch, memoryRouter, mount, resetDom, waitFor } from './party-preview-dom.js';

const endpoint = '/api/v1/settings/data-sources';
const legacy = '/settings?section=sources&source=factory-progress-v1';
const history = '/imports?view=history&dataSource=factory-progress-v1';
const publication = {
  batchId: 'factory-batch',
  factoryName: '合成工厂',
  coverage: 'full_snapshot',
  committedAt: '2026-11-24T04:20:00.000Z',
} as const;
let mounted: ReturnType<typeof mount> | undefined;

afterEach(async () => {
  await act(() => mounted?.unmount());
  mounted = undefined;
  resetDom();
});

it('管理员书签打开代工厂数据源，发布批次往返保留来源和焦点', async () => {
  open(legacy, 'admin');
  await showSources({ ...publication, reportDay: localDate('2026-11-23') });

  expect(sources().querySelector('a[aria-current="page"]')?.textContent).toBe('代工厂进度');
  expect(sources().textContent).toContain('完整快照');
  expect(sources().textContent).toContain('合成工厂');
  expect(sources().querySelector('time[datetime="2026-11-23"]')?.textContent).toBe('2026-11-23');
  expect(sources().querySelector('time[datetime="2026-11-24T04:20:00.000Z"]')).not.toBeNull();
  expect(sources().textContent).not.toContain('待业务签收');
  const published = publicationLink();
  expect(published.getAttribute('href')).toBe('/imports/factory-batch?view=history&dataSource=factory-progress-v1');

  published.focus();
  click(published);
  const backLink = () => [...document.querySelectorAll(`main a[href="${history}"]`)]
    .find((link) => link.textContent === '返回数据接入');
  await waitFor(() => backLink() !== undefined);
  const back = backLink();
  if (!(back instanceof HTMLAnchorElement)) throw new Error('发布批次没有返回数据接入链接');
  click(back);
  await showSources(publication);
  expect(sources().textContent).toContain('报表业务日未登记');
  expect(document.activeElement).toBe(publicationLink());
});

it('数据接入只在管理员打开来源概览后请求数据源', async () => {
  open('/imports', 'admin');
  const sourceLink = 'a[href="/imports?view=history&dataSource=overview"]';
  await waitFor(() => document.querySelector(sourceLink) !== null);
  expect(calls.some(({ url }) => url === endpoint)).toBe(false);
  const lookup = document.querySelector(sourceLink);
  if (!(lookup instanceof HTMLAnchorElement)) throw new Error('历史没有按来源查看入口');
  expect(lookup.textContent).toBe('按来源查看');
  click(lookup);
  await showSources(publication);
  expect(sources().querySelector('a[aria-current="page"]')?.textContent).toBe('采购订单总表');
});

it.each([legacy, history])('采购直开 %s 时仍无法读取管理员数据源', async (address) => {
  open(address, 'buyer');
  const expected = address === legacy ? '这个角色看不到这页。' : '导入批次历史';
  await waitFor(() => (document.body.textContent ?? '').includes(expected));
  expect(calls.some(({ url }) => url === endpoint)).toBe(false);
  expect(document.querySelector('[aria-label="Excel 数据源"]')).toBeNull();
  expect(document.body.textContent ?? '').toContain(expected);
});

async function showSources(latest: typeof publication & { readonly reportDay?: ReturnType<typeof localDate> }) {
  const body: DataSourcesResponse = { sources: [
    { template: 'po-master-v1', lastPublication: null },
    { template: 'factory-progress-v1', lastPublication: latest },
  ] };
  await waitFor(() => calls.some(({ url, signal }) => url === endpoint && signal?.aborted !== true));
  await act(() => { fulfill({ urlPart: endpoint, status: 200, body }); });
}

function sources(): Element {
  const region = document.querySelector('[aria-label="Excel 数据源"]');
  if (region === null) throw new Error('页面没有 Excel 数据源');
  return region;
}

function publicationLink(): HTMLAnchorElement {
  const link = [...sources().querySelectorAll('a')].find((item) => item.textContent === '查看发布批次');
  if (!(link instanceof HTMLAnchorElement)) throw new Error('页面没有发布批次链接');
  return link;
}

function open(address: string, role: Role): void {
  installFetch();
  mounted = mount(memoryRouter(element(AppRoutes, { user: { id: entityId('user-1'), name: '合成账号', roles: [role] } }), address));
}
