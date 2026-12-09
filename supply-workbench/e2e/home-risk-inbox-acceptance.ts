import assert from 'node:assert/strict';
import { join } from 'node:path';
import { URLSearchParams } from 'node:url';
import type { Locator, Page, Request } from '../node_modules/.pnpm/node_modules/playwright/index.js';
import { writeAcceptanceJson } from './acceptance-diagnostics.ts';
import { seedDemoFixture } from './procurement-today-acceptance.ts';
import { sidebarBack, sidebarGroup, sidebarNavigation } from './sidebar.ts';

export async function checkHomeRiskInbox({ desktop, mobile, origin, out }: {
  readonly desktop: Page;
  readonly mobile: Page;
  readonly origin: URL;
  readonly out: string;
}) {
  seedDemoFixture(new URL('../fixtures/demo/home-risk-inbox.sql', import.meta.url));
  try {
    await desktop.setViewportSize({ width: 1440, height: 900 });
    const watch = await Promise.all([
      checkHomeWatch(desktop, origin, out, 'desktop'), checkHomeWatch(mobile, origin, out, 'mobile'),
    ]);
    const wide = await checkRiskInbox(desktop, origin, out, 'desktop');
    const narrow = await checkRiskInbox(mobile, origin, out, 'mobile');
    const thirdBrandDelivery = await checkThirdBrandDelivery(desktop, origin);
    const filteredRoundTrip = await checkFilteredRiskRoundTrip(desktop, origin);
    const result = { checks: [wide, narrow], watch, thirdBrandDelivery, filteredRoundTrip };
    await writeAcceptanceJson(join(out, 'home-risk-inbox.json'), result);
    return result;
  } finally {
    seedDemoFixture(new URL('../fixtures/demo/home-risk-inbox-cleanup.sql', import.meta.url));
  }
}

async function checkHomeWatch(page: Page, origin: URL, out: string, input: 'desktop' | 'mobile') {
  const home = new URL('/home?store=unassigned&view=all', origin);
  const metrics = page.getByRole('group', { name: '事项概览' });
  const watch = metrics.getByRole('button', { name: /^需要关注/u });
  await watch.waitFor();
  const query = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === '/api/v1/lines' && url.searchParams.get('includeRiskInboxEligibility') === 'true';
  });
  await page.goto(home.href);
  const response = await query;
  assert.equal(response.status(), 200);
  const payload: { items: { id: string; nextDue: { riskInboxEligible?: boolean } | null }[] } = await response.json();
  assert.equal(payload.items.find(({ id }) => id === 'inbox-risk-overdue')?.nextDue?.riskInboxEligible, true);
  await verifyGroupedHomeNavigation(page, input);
  const tracking = page.getByRole('region', { name: '事项跟踪明细', exact: true });
  const risk = metrics.getByRole('button', { name: /^交期风险/u });
  const pureRisk = tracking.getByRole('row').filter({ hasText: 'SYN-RISK-OVERDUE' });
  const all = metrics.getByRole('button', { name: /^进行中事项/u });
  const choose = (control: Locator) => input === 'mobile' ? control.tap() : control.press('Enter');
  await pureRisk.waitFor();
  assert.equal(await all.getAttribute('aria-pressed'), 'true');
  await choose(watch);
  await pureRisk.waitFor({ state: 'hidden' });
  const count = await tracking.getByRole('status').innerText();
  const countOnCard = async () => (await watch.locator('.metric-card-value').innerText()).replace(/\s+/gu, '');
  const expectedCount = count.replace(/\s+/gu, '');
  assert.equal(await countOnCard(), expectedCount);
  const reason = tracking.getByRole('combobox', { name: '筛选关注原因' });
  await reason.click();
  const options = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)');
  await options.getByText('待确认交期', { exact: true }).waitFor();
  assert.equal(await options.getByText('已逾期', { exact: true }).count(), 0);
  assert.equal(await options.getByText('确认到货晚于需求', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  await options.waitFor({ state: 'hidden' });
  await page.screenshot({ path: join(out, `home-watch-${input}.png`) });

  await choose(all);
  await pureRisk.waitFor();
  assert.equal(await countOnCard(), expectedCount);
  await choose(watch);
  await pureRisk.waitFor({ state: 'hidden' });
  await choose(risk);
  const riskHome = new URL(home);
  riskHome.searchParams.set('view', 'risk');
  await page.waitForURL(riskHome.href);
  await risk.and(metrics.getByRole('button', { pressed: true })).waitFor();
  await pureRisk.getByText('确认到货日', { exact: true }).waitFor();
  assert.equal(await countOnCard(), expectedCount);
  const riskInbox = tracking.getByRole('link', { name: '查看风险批次清单', exact: true });
  await choose(riskInbox);
  const result = page.getByRole('region', { name: '交期风险待处理', exact: true });
  const batch = result.getByRole('row').filter({ hasText: 'SYN-RISK-OVERDUE' }).getByRole('link', { name: /第 1 批/u });
  await batch.waitFor();
  await choose(batch);
  await page.waitForURL((url) => url.pathname === '/lines/inbox-risk-overdue' && url.searchParams.get('focusBatch') === 'inbox-risk-overdue:1');
  await page.getByRole('region', { name: '批次' }).getByRole('heading', { name: '第 1 批', exact: true }).waitFor();
  await choose(page.getByRole('link', { name: '返回交期风险待处理', exact: true }));
  await batch.and(page.locator(':focus')).waitFor();
  await choose(result.getByRole('link', { name: '返回首页', exact: true }));
  await page.waitForURL(riskHome.href);
  await riskInbox.and(page.locator(':focus')).waitFor();

  const bookmark = new URL('/home?store=unassigned&q=SYN-RISK-OVERDUE', origin);
  await page.goto(bookmark.href);
  await watch.and(metrics.getByRole('button', { pressed: true })).waitFor();
  await tracking.getByRole('status').filter({ hasText: /^0 件$/u }).waitFor();
  assert.equal(await pureRisk.count(), 0, '旧关注收藏保留原来的结果范围');

  const legacy = new URL('/home?store=unassigned&signal=overdue&q=SYN-RISK-OVERDUE', origin);
  await page.goto(legacy.href);
  await pureRisk.waitFor();
  assert.equal(page.url(), legacy.href);
  return { input, count, inlineRisk: true, sameBatch: 'inbox-risk-overdue:1', allRowsKept: true,
    legacySignalKept: true, returnFocus: true, hiddenReasons: ['overdue', 'late'] };
}

async function checkFilteredRiskRoundTrip(page: Page, origin: URL) {
  seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout.sql', import.meta.url));
  try {
    const search = '合成逾期事项';
    const query = new URLSearchParams({ view: 'risk', owner: '0199f0a0-0000-7000-8000-000000000002',
      signal: 'overdue', q: search, page: '2' });
    const home = new URL('/home?' + query, origin);
    await page.goto(home.href);
    const tracking = page.getByRole('region', { name: '事项跟踪明细', exact: true });
    const row = tracking.getByRole('row').filter({ hasText: 'SYN-HOME-11' });
    await row.waitFor();
    await tracking.getByRole('status').filter({ hasText: /^18 件$/u }).waitFor();
    const entry = tracking.getByRole('link', { name: '查看风险批次清单', exact: true });
    await entry.press('Enter');
    const batchList = page.getByRole('region', { name: '交期风险待处理', exact: true });
    await batchList.getByRole('link', { name: '返回首页', exact: true }).press('Enter');
    await page.waitForURL(home.href);
    await entry.and(page.locator(':focus')).waitFor();
    await row.waitFor();
    const searchBox = tracking.getByRole('textbox', { name: '搜索事项', exact: true });
    assert.equal(await searchBox.inputValue(), search);

    const risk = page.getByRole('group', { name: '事项概览' }).getByRole('button', { name: /^交期风险/u, pressed: true });
    await risk.press('Enter');
    await tracking.getByRole('heading', { name: '事项跟踪明细', exact: true }).and(page.locator(':focus')).waitFor();
    assert.equal(page.url(), home.href, '重复激活交期风险时保留查询和页码');
    assert.equal(await searchBox.inputValue(), search);
    assert.equal(await row.count(), 1);
    return { page: 2, matches: 18, focusRestored: true, activeRiskPreservesQuery: true };
  } finally {
    seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout-cleanup.sql', import.meta.url));
  }
}

async function verifyGroupedHomeNavigation(page: Page, input: 'desktop' | 'mobile'): Promise<void> {
  const isMobile = input === 'mobile';
  const activate = (control: Locator) => isMobile ? control.tap() : control.press('Enter');
  const drawer = page.getByRole('dialog', { name: '导航', exact: true });
  if (isMobile) await page.getByRole('button', { name: '打开菜单', exact: true }).tap();
  const menu = sidebarNavigation(isMobile ? drawer : page);
  const items = await menu.locator('.shell-nav-item').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')));
  const developmentIndex = items.indexOf('新品开发');
  assert.ok(developmentIndex > 0);
  assert.deepEqual(items.slice(developmentIndex - 1, developmentIndex + 2), ['采购履约', '新品开发', '产品档案']);
  assert.equal(await menu.getByRole('link', { name: '新品开发', exact: true }).getAttribute('href'), '/progress/development');
  for (const [group, labels] of [
    ['采购履约', ['待处理', '订单查询', '按店铺交付', '订单与任务排期', '管理看板']],
    ['产品档案', ['橱窗', '档案列表']],
  ] as const) {
    await activate(sidebarGroup(menu, group));
    const links = menu.getByRole('link');
    await links.last().waitFor();
    assert.deepEqual(await links.allTextContents(), labels);
    await activate(sidebarBack(menu));
  }
  if (isMobile) {
    await drawer.getByRole('button', { name: '关闭导航', exact: true }).tap();
    await drawer.waitFor({ state: 'hidden' });
  }
}

async function checkRiskInbox(page: Page, origin: URL, out: string, input: 'desktop' | 'mobile') {
  const home = new URL('/home?store=unassigned&view=risk', origin);
  await page.goto(home.href);
  const entry = page.getByRole('region', { name: '事项跟踪明细' }).getByRole('link', { name: '查看风险批次清单', exact: true });
  await entry.waitFor();
  if (input === 'desktop') await page.screenshot({ path: join(out, 'home-risk-inbox-start.png'), animations: 'disabled' });
  const reads: URL[] = [];
  const noteRiskRead = (request: Request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/today/risk') reads.push(url);
  };
  page.on('request', noteRiskRead);
  if (input === 'mobile') await entry.tap();
  else await entry.press('Enter');
  await page.waitForURL((url) => url.pathname === '/today' && url.searchParams.get('view') === 'risk', { timeout: 8000 });
  const inbox = new URL(page.url());
  assert.equal(inbox.searchParams.get('store'), 'unassigned');
  const queue = page.getByRole('region', { name: '交期风险待处理', exact: true });
  const split = queue.getByRole('row').filter({ hasText: 'SYN-RISK-1000' });
  await checkSplit(queue, split);
  page.off('request', noteRiskRead);
  assert.equal(reads.length, 1, '一次打开只读一次风险清单');
  assert.equal(reads[0]?.searchParams.get('store'), 'unassigned');
  const overdue = queue.getByRole('row').filter({ hasText: 'SYN-RISK-OVERDUE' });
  await overdue.getByText('已逾期', { exact: true }).waitFor();
  await overdue.getByText('确认到货晚于需求', { exact: true }).waitFor();
  assert.equal(await overdue.count(), 1, '双原因按一批显示');
  const later = queue.getByRole('row').filter({ hasText: 'SYN-RISK-LATER' });
  assert.equal(await later.count(), 1, '只展示该单有风险的第二批');
  await later.getByRole('link', { name: /第 2 批/u }).waitFor();
  assert.equal(await queue.getByRole('row').filter({ hasText: 'SYN-RISK-NO-BATCH' }).count(), 0);
  assert.equal(await queue.getByRole('row').filter({ hasText: 'SYN-RISK-DIRECT' }).count(), 0);
  await page.screenshot({ path: join(out, `home-risk-inbox-${input}.png`), animations: 'disabled' });
  const batch = split.getByRole('link');
  if (input === 'mobile') await batch.tap();
  else await batch.press('Enter');
  await page.waitForURL((url) => url.pathname === '/lines/inbox-risk-split' && url.searchParams.get('focusBatch') === 'inbox-risk-split:2');
  const batches = page.getByRole('region', { name: '批次', exact: true });
  await batches.locator('li[tabindex="-1"]:focus').getByRole('heading', { name: '第 2 批', exact: true }).waitFor();
  if (input === 'desktop') await page.goBack();
  else {
    await checkRelatedRiskReturn(page, input);
    await page.getByRole('link', { name: '返回交期风险待处理', exact: true }).tap();
  }
  await page.waitForURL(inbox.href);
  await batch.and(page.locator(':focus')).waitFor();
  if (input === 'desktop') {
    const reason = queue.getByRole('combobox', { name: '交期风险原因', exact: true });
    await reason.focus();
    await reason.selectOption('late');
    await page.waitForURL((url) => url.searchParams.get('reason') === 'late');
    await reason.and(page.locator(':focus')).waitFor();
    await split.getByText('确认到货晚于需求', { exact: true }).waitFor();
    const detailBack = queue.getByRole('link', { name: /SYN-RISK-1000.*第 2 批/u });
    const filtered = page.url();
    await detailBack.press('Enter');
    await checkRelatedRiskReturn(page, input);
    await page.getByRole('link', { name: '返回交期风险待处理', exact: true }).press('Enter');
    await page.waitForURL(filtered);
    await detailBack.and(page.locator(':focus')).waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const otherStore = await page.request.get(new URL('/api/v1/today/risk?store=dafuyan', origin).href);
    assert.ok(otherStore.ok());
    const otherRows = (await otherStore.json()).items;
    assert.ok(otherRows.some(({ batchId }: { batchId: string }) => batchId === 'inbox-risk-shop:1'));
    assert.ok(otherRows.every(({ batchId }: { batchId: string }) => batchId !== 'inbox-risk-split:2'));
    const mismatched = await page.request.get(new URL('/api/v1/lines/inbox-risk-shop?store=unassigned', origin).href);
    assert.equal(mismatched.status(), 404);
  }
  await queue.getByRole('link', { name: '返回首页', exact: true }).press('Enter');
  await page.waitForURL(home.href);
  await entry.and(page.locator(':focus')).waitFor();
  return { input, exactBatch: true, laterBatch: true, returnFocus: true, relatedOrderReturn: true, homeReturnFocus: true,
    unassignedScope: true, distinctReasons: true, activationReads: reads.length };
}

async function checkRelatedRiskReturn(page: Page, input: 'desktop' | 'mobile') {
  const original = page.url();
  const related = page.getByRole('region', { name: '关联采购事项', exact: true })
    .getByRole('link', { name: /SYN-RISK-NO-BATCH$/u }).and(page.locator('a[href]'));
  if (input === 'mobile') await related.tap();
  else await related.press('Enter');
  await page.getByRole('heading', { name: 'SYN-RISK-NO-BATCH', exact: true }).waitFor();
  const returnLink = page.getByRole('link', { name: '返回原订单', exact: true });
  if (input === 'mobile') await returnLink.tap({ timeout: 8000 });
  else await returnLink.press('Enter', { timeout: 8000 });
  await page.waitForURL(original);
  await related.and(page.locator(':focus')).waitFor();
}

async function checkThirdBrandDelivery(page: Page, origin: URL) {
  const listing = new URL('/lines?lens=delivery&q=SYN-RISK-THIRD&pageSize=20', origin);
  await page.goto(listing.href);
  const results = page.getByRole('region', { name: '按店铺交付结果', exact: true });
  const row = results.locator('tr[data-row-key="inbox-risk-third"]');
  const order = row.getByRole('link', { name: /合成交期验收 · SYN-RISK-THIRD/u });
  await openAndReturn(order, 'SYN-RISK-THIRD');
  await row.getByText(/^合成第三品牌 ·/u).waitFor();
  await row.getByRole('button', { name: '展开来源', exact: true }).press('Enter');
  const source = results.getByRole('region', { name: '成品与关联采购事项', exact: true });
  await openAndReturn(source.getByRole('link', { name: /SYN-RISK-THIRD-MAT/u }), 'SYN-RISK-THIRD-MAT');
  return { finished: true, material: true, returnFocus: true };

  async function openAndReturn(link: Locator, po: string) {
    await link.press('Enter');
    await page.getByRole('heading', { name: po, exact: true }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get('store'), 'all');
    await sidebarNavigation(page).getByRole('link', { name: '按店铺交付', exact: true, current: 'page' }).waitFor();
    await page.getByRole('link', { name: '返回按店铺交付', exact: true }).press('Enter');
    await page.waitForURL((url) => url.pathname === '/lines' && url.searchParams.get('q') === listing.searchParams.get('q'));
    await link.and(page.locator(':focus')).waitFor();
  }
}

async function checkSplit(queue: Locator, split: Locator) {
  await split.getByText('确认到货晚于需求', { exact: true }).waitFor();
  assert.equal(await split.count(), 1);
  const text = (await split.innerText()).replace(/\s+/gu, ' ');
  assert.match(text, /第 2 批/u);
  assert.match(text, /未发 400 件/u);
  assert.match(text, /负责人 采购甲/u);
  const asOf = (await queue.getByRole('status').innerText()).match(/\d{4}-\d{2}-\d{2}/u)?.[0];
  assert.ok(asOf, '风险清单显示业务日期');
  const required = new Date(asOf);
  required.setUTCDate(required.getUTCDate() + 1);
  const confirmed = new Date(asOf);
  confirmed.setUTCDate(confirmed.getUTCDate() + 2);
  assert.ok(text.includes(`需求到货日 ${required.toISOString().slice(0, 10)}`));
  assert.ok(text.includes(`确认到货日 ${confirmed.toISOString().slice(0, 10)}`));
}
