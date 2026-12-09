import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Locator, Page, Route } from '../node_modules/.pnpm/node_modules/playwright/index.js';

const path = '/dashboard?from=2025-01-01&to=2025-02-28&lane=finished';
const summary = '协同摘要';
const details = '卡点明细';
const held = (url: URL) => url.pathname === '/api/v1/plan/progress' && url.searchParams.get('from') === '2025-01-01'
  && url.searchParams.get('to') === '2025-02-28' && !url.searchParams.has('includeItems');
const cohort = ['/api/v1/dashboard/stuck', '/api/v1/dashboard/suppliers', '/api/v1/dashboard/buyers'];

export async function checkDashboardWorkspace({ page, origin, out }: {
  readonly page: Page;
  readonly origin: URL;
  readonly out: string;
}) {
  const originalViewport = page.viewportSize();
  await page.setViewportSize({ width: 1440, height: 900 });
  try {
    const loading = await delayOverview(page, origin, out);
    const overview = await alignedPair(page, { main: /^卡点清单/u, side: summary });
    assert.ok(Math.abs(loading.tableTop - overview.mainTop) <= 2, JSON.stringify({ loading, overview }));
    await page.screenshot({ path: join(out, 'dashboard-overview-1440.png'), animations: 'disabled' });

    const tabs = page.getByRole('navigation', { name: '管理看板视图' });
    await tabs.getByRole('link', { name: '供应商表现', exact: true }).click();
    const suppliers = await alignedPair(page, { main: '供应商交付', side: '近 8 周准时率' });
    assertQuery(page);
    await page.screenshot({ path: join(out, 'dashboard-suppliers-1440.png'), animations: 'disabled' });

    await tabs.getByRole('link', { name: '采购负荷', exact: true }).click();
    await page.getByRole('heading', { name: '已归属负责人', exact: true }).waitFor();
    assertQuery(page);
    await page.screenshot({ path: join(out, 'dashboard-buyers-1440.png'), animations: 'disabled' });
    await checkMembersEntry(page, origin);

    await page.setViewportSize({ width: 320, height: 800 });
    const memberEntry = await position(page.getByRole('link', { name: '按负责人查看', exact: true }));
    assert.ok(memberEntry.height >= 32);
    await tabs.getByRole('link', { name: '协调总览', exact: true }).click();
    const mobile = await stackedPair(page);
    assertQuery(page);
    await page.screenshot({ path: join(out, 'dashboard-overview-320.png'), animations: 'disabled' });
    return { loading, overview, suppliers, mobile };
  } finally {
    if (originalViewport !== null) await page.setViewportSize(originalViewport);
  }
}

async function checkMembersEntry(page: Page, origin: URL) {
  const address = page.url();
  const buyers = page.getByRole('region', { name: '已归属负责人' });
  const entry = buyers.getByRole('link', { name: '按负责人查看', exact: true });
  const focused = page.locator(':focus');
  assert.equal(await entry.getAttribute('href'), '/members');
  await buyers.getByRole('heading', { name: '已归属负责人' }).focus();
  await page.keyboard.press('Tab');
  await entry.and(focused).waitFor();
  await page.keyboard.press('Enter');
  await page.waitForURL(new URL('/members', origin).href);
  await page.getByRole('searchbox', { name: '搜索成员' }).waitFor();
  const breadcrumb = page.getByRole('navigation', { name: '当前位置' });
  assert.equal(await breadcrumb.getByRole('link', { name: '成员', exact: true }).getAttribute('aria-current'), 'page');

  await page.goBack();
  await page.waitForURL(address);
  await entry.and(focused).waitFor();
}

async function delayOverview(page: Page, origin: URL, out: string) {
  const resume = Promise.withResolvers<void>();
  const schedule = Promise.withResolvers<void>();
  let delivery: Promise<void> | undefined;
  async function delay(route: Route) {
    const response = route.fetch().then((response) => {
      assert.ok(response.ok(), '排期汇总应返回成功响应');
      return response;
    });
    schedule.resolve(response.then(() => undefined));
    delivery = Promise.all([response, resume.promise]).then(([result]) => route.fulfill({ response: result }));
    await delivery;
  }
  await page.route(held, delay);
  const otherReads = Promise.all(cohort.map((path) => page.waitForEvent('requestfinished', {
    predicate: (request) => new URL(request.url()).pathname === path,
  })));
  let tableTop: number;
  try {
    await page.goto(new URL(path, origin).href);
    await Promise.all([otherReads, schedule.promise]);
    const loading = page.getByRole('status').filter({ hasText: '正在读取协调总览' });
    await loading.waitFor();
    assert.equal(await page.getByRole('region', { name: details, exact: true }).count(), 0);
    assert.equal(await page.getByRole('heading', { name: summary, exact: true }).count(), 0);
    const table = await position(page.locator('.dashboard-loading__table'));
    tableTop = table.y;
    await page.screenshot({ path: join(out, 'dashboard-overview-waiting-1440.png'), animations: 'disabled' });
  } finally {
    resume.resolve();
    try {
      await delivery;
    } finally {
      await page.unroute(held, delay);
    }
  }
  await page.getByRole('region', { name: details, exact: true }).waitFor();
  await page.getByRole('heading', { name: summary, exact: true }).waitFor();
  assert.equal(await page.getByRole('status').filter({ hasText: '正在读取协调总览' }).count(), 0);
  return { held: '/api/v1/plan/progress', completed: cohort, tableTop };
}

async function alignedPair(page: Page, { main, side }: { readonly main: string | RegExp; readonly side: string }) {
  const heading = (name: string | RegExp) => page.getByRole('heading', { name, level: 2, exact: true });
  const [mainTitle, sideTitle] = await Promise.all([position(heading(main)), position(heading(side))]);
  const panel = (name: string | RegExp) => heading(name).locator('xpath=ancestor::*[self::section or self::aside][1]');
  const [mainPanel, sidePanel] = await Promise.all([position(panel(main)), position(panel(side))]);
  assert.ok(Math.abs(mainTitle.y - sideTitle.y) <= 1, JSON.stringify({ mainTitle, sideTitle }));
  assert.ok(sidePanel.x >= mainPanel.x + mainPanel.width && sidePanel.width >= 300 && sidePanel.width < mainPanel.width);
  return { mainY: mainTitle.y, sideY: sideTitle.y, mainTop: mainPanel.y, mainWidth: mainPanel.width, sideWidth: sidePanel.width };
}

async function stackedPair(page: Page) {
  const [list, aside] = await Promise.all([
    position(page.getByRole('region', { name: details, exact: true })),
    position(page.getByRole('complementary', { name: summary, exact: true })),
  ]);
  assert.ok(Math.abs(list.x - aside.x) <= 1 && Math.abs(list.width - aside.width) <= 1);
  assert.ok(aside.y >= list.y + list.height && list.width <= 320);
  const pageWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  assert.equal(pageWidth, 320);
  return { listX: list.x, listWidth: list.width, asideX: aside.x, asideWidth: aside.width, pageWidth };
}

async function position(locator: Locator) {
  await locator.waitFor();
  const box = await locator.boundingBox();
  assert.ok(box, '区块应有可测量的位置');
  return box;
}

function assertQuery(page: Page) {
  const expected = new URL(path, 'http://127.0.0.1').searchParams;
  const current = new URL(page.url()).searchParams;
  for (const name of ['from', 'to', 'lane']) assert.equal(current.get(name), expected.get(name));
}
