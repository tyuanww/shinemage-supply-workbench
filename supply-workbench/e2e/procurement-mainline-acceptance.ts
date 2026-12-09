import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { URLSearchParams } from 'node:url';
import type { DirectorProject, ManagementDecision, ManagementMeeting, WeeklyReport } from '../packages/contracts/src/index.ts';
import type { Locator, Page, Request, Route } from '../node_modules/.pnpm/node_modules/playwright/index.js';
import { sidebarLink, sidebarNavigation, sidebarRoot } from './sidebar.ts';

const finishedPo = 'PO20261117009001';
const finishedName = '测试成品水';
const developmentMaterialPo = 'PO20261117009103';
const developmentMaterialId = 'procurement-component:PO20261117009103:99010003';
const store = 'dafuyan';
const storeName = '达肤妍';
const otherStoreName = '译龄';

type Scenario = { readonly origin: URL; readonly out: string };

export async function checkStoreSchedule({ page, manager, origin, out }: Scenario & { readonly page: Page; readonly manager: Page }) {
  await manager.goto(new URL('/progress/schedule', origin).href);
  const navigation = sidebarNavigation(manager);
  const followUpEntry = await sidebarLink(navigation, '采购履约', '订单查询');
  await followUpEntry.click();
  await manager.getByRole('radio', { name: '按店铺交付', exact: true }).press('Space');
  await manager.waitForURL(new URL('/lines?lens=delivery', origin).href);
  await navigation.getByRole('link', { name: '按店铺交付', exact: true, current: 'page' }).waitFor();
  const current = manager.getByRole('region', { name: '按店铺交付结果', exact: true });
  const finished = current.getByRole('link', { name: finishedName, exact: true });
  const storeFilter = manager.getByRole('combobox', { name: '店铺', exact: true });
  await storeFilter.selectOption(store);
  await finished.waitFor();
  const breadcrumb = manager.locator('header').getByRole('navigation', { name: '当前位置' });
  await breadcrumb.getByText('采购履约', { exact: true }).waitFor();
  await breadcrumb.getByText('按店铺交付', { exact: true }).waitFor();
  const filters = manager.getByRole('region', { name: '店铺交付筛选' });
  const table = await current.getByRole('table').last().boundingBox();
  const viewport = manager.viewportSize();
  assert.ok(table && viewport);
  assert.ok(table.x + table.width <= viewport.width, '店铺交付表格应容纳在桌面可视范围');
  assert.ok(table.y < viewport.height, '桌面首屏应能看到订单清单');

  const dated = new URL(manager.url());
  dated.searchParams.set('deliveryWeek', '2000-01-03');
  await manager.goto(dated.href);
  const week = filters.getByRole('button', { name: /^所在周/u });
  await week.click();
  const calendar = manager.getByRole('dialog', { name: '选择交付周' });
  await calendar.locator('[data-day="2000-01-12"]').getByRole('button').click();
  await manager.waitForURL((url) => url.searchParams.get('deliveryWeek') === '2000-01-10');
  await filters.getByRole('button', { name: '所在周 2000-01-10 至 2000-01-16' }).waitFor();
  const expected = manager.getByRole('group', { name: '交付范围' }).getByRole('button', { name: /^当周应到/u });
  await expected.click();
  await manager.waitForURL((url) => url.searchParams.get('deliveryView') === 'expected');
  await current.getByRole('status').and(current.getByText('匹配 0 行', { exact: true })).waitFor();
  await current.getByRole('button', { name: '清空筛选' }).click();
  await manager.waitForURL((url) => url.searchParams.get('deliveryWeek') === '2000-01-10' && !url.searchParams.has('deliveryView'));
  await week.click();
  await calendar.getByRole('button', { name: '回到本周' }).click();
  await manager.waitForURL((url) => !url.searchParams.has('deliveryWeek'));

  await filters.getByText('更多筛选', { exact: true }).click();
  const oa = await filters.getByRole('combobox', { name: 'OA 需求' }).boundingBox();
  const stay = filters.getByRole('combobox', { name: '停留天数' });
  const days = await stay.boundingBox();
  const belowFilters = await current.getByRole('table').last().boundingBox();
  assert.ok(oa && days && belowFilters);
  assert.ok(days.x > oa.x && belowFilters.y > days.y, 'OA、停留天数和表格的位置应从筛选条到结果');
  const stage = filters.getByRole('combobox', { name: '订单阶段' });
  await stage.selectOption('stage:no_batch');
  await manager.waitForURL((url) => url.searchParams.get('drill') === 'stage:no_batch');
  await current.getByRole('status').and(current.getByText(/^匹配 [1-9][\d,]* 行$/u)).waitFor();
  await stay.selectOption('15+');
  await manager.waitForURL((url) => url.searchParams.get('stay') === '15+' && url.searchParams.get('drill') === 'stage:no_batch');
  const clear = current.getByRole('button', { name: '清空筛选' });
  await clear.press('Enter');
  await manager.waitForURL((url) => url.searchParams.get('store') === store && !url.searchParams.has('drill') && !url.searchParams.has('stay'));
  await finished.waitFor();
  await storeFilter.selectOption({ label: otherStoreName });
  await current.getByText('所选范围没有进行中的成品订单行。', { exact: true }).waitFor();
  assert.equal(await finished.count(), 0);

  await page.goto(new URL('/progress?store=' + store, origin).href);
  await page.getByRole('button', { name: '搜索排期', exact: true }).click();
  const scheduleSearch = page.getByRole('textbox', { name: '搜索排期', exact: true });
  await scheduleSearch.fill(finishedPo);
  await scheduleSearch.press('Enter');
  await page.getByRole('region', { name: '匹配成品订单' }).getByRole('button', { name: new RegExp(`^(查看|建立)排期 ${finishedName}$`, 'u') }).click();
  const panel = page.getByRole('dialog', { name: '成品订单排期' });
  const line = panel.getByRole('link', { name: '成品订单行详情', exact: true });
  await line.waitFor();
  assert.equal(new URL(await line.getAttribute('href') ?? '', origin).searchParams.get('store'), store);
  const basis = '合成验收周期依据';
  for (const [label, days] of [['下单至齐料（天）', '3'], ['生产周期（天）', '4'], ['生产结束至交付（天）', '2']]) {
    await panel.getByRole('spinbutton', { name: label, exact: true }).fill(days);
  }
  await panel.getByLabel('周期依据', { exact: true }).fill(basis);
  const preview = panel.getByRole('list', { name: '计划节点预览' });
  await preview.getByText('交付 2026-11-26', { exact: true }).waitFor();
  await panel.getByRole('button', { name: '建立排期', exact: true }).click();
  const stages = panel.getByRole('list', { name: '已建排期节点' });
  await stages.waitFor();
  await page.reload();
  await stages.waitFor();
  assert.deepEqual(await stages.getByRole('button', { name: /^(下单|齐料|生产|交付)$/ }).allTextContents(), ['下单', '齐料', '生产', '交付']);
  await panel.getByText('周期依据 ' + basis + ' · 齐料间隔 3 天 · 生产 4 天 · 交付间隔 2 天', { exact: true }).waitFor();
  await panel.getByRole('button', { name: /^关\s*闭$/ }).first().click();
  await panel.waitFor({ state: 'hidden' });
  await page.getByText('月', { exact: true }).click();
  await page.waitForURL((url) => url.searchParams.get('scale') === 'month' && url.searchParams.get('store') === store);
  const scheduleResult = page.getByRole('region', { name: '排期结果' });
  await checkScheduleLoading(page, out);
  assert.equal(new URL(page.url()).searchParams.get('scale'), 'month');
  assert.equal(new URL(page.url()).searchParams.get('store'), store);
  const monthChart = scheduleResult.getByRole('region', { name: '排期甘特图' });
  await monthChart.locator('[data-scale=month] .planning-record-link').filter({ hasText: '生产' }).first().waitFor();
  assert.equal(await page.getByText(/按负责人分组|点任务条打开|本月排期/u).count(), 0);
  const orderSummary = scheduleResult.getByRole('region', { name: '排期订单', exact: true });
  await orderSummary.waitFor();
  const summaryRail = scheduleResult.getByRole('complementary', { name: '排期摘要', exact: true });
  assert.equal(await summaryRail.getByRole('region', { name: '排期订单', exact: true }).count(), 1, '排期订单应在右侧摘要栏');
  assert.equal(await orderSummary.count(), 1, '同一排期清单只出现一次');
  const [chartBox, summaryBox] = await Promise.all([monthChart.boundingBox(), orderSummary.boundingBox()]);
  assert.ok(chartBox && summaryBox && chartBox.x + chartBox.width <= summaryBox.x, '桌面排期订单位于时间轴右侧');
  await page.screenshot({ path: join(out, 'procurement-schedule.png'), animations: 'disabled' });
  const railOrder = orderSummary.getByRole('button', { name: `查看订单排期 ${finishedName}`, exact: true });
  await railOrder.press('Enter');
  await panel.waitFor();
  await panel.getByRole('button', { name: /^关\s*闭$/u }).first().press('Enter');
  await panel.waitFor({ state: 'hidden' });
  await railOrder.and(page.locator(':focus')).waitFor();
  await page.getByRole('region', { name: '匹配成品订单' }).getByRole('button', { name: new RegExp(`^(查看|建立)排期 ${finishedName}$`, 'u') }).click();
  await stages.getByRole('button', { name: '下单', exact: true }).click();
  const stageDetail = page.getByRole('dialog').filter({ has: page.getByRole('link', { name: '打开订单行', exact: true }) });
  await page.waitForURL(({ searchParams }) => searchParams.has('procurementTask'));
  const scheduleUrl = page.url();
  const stageOrderLink = stageDetail.getByRole('link', { name: '打开订单行', exact: true });
  const order = new URL(await stageOrderLink.getAttribute('href') ?? '', origin);
  assert.equal(order.searchParams.get('store'), store);
  await stageOrderLink.click();
  await page.getByRole('link', { name: '返回订单与任务排期', exact: true }).click();
  await page.waitForURL(scheduleUrl);
  await stageDetail.getByText(finishedPo + ' · ' + finishedName, { exact: true }).waitFor();
  await checkScheduleWindow(page, origin, out);
  await checkNarrowMonthAxis(page, origin);
  await page.goto(new URL('/today', origin).href);
  const scheduleTab = page.getByRole('main').getByRole('tab', { name: '今日排期', exact: true });
  await scheduleTab.press('Enter');
  await page.waitForURL((url) => url.pathname === '/today' && url.searchParams.get('group') === 'schedule');
  await page.getByRole('button', { name: '下单', exact: true }).filter({ hasText: finishedPo }).press('Enter');
  const task = page.getByRole('dialog');
  await task.getByText(finishedPo + ' · ' + finishedName, { exact: true }).waitFor();
  await task.getByRole('button', { name: /^关\s*闭$/ }).last().click();
  await task.waitFor({ state: 'hidden' });
  const planning = await sidebarLink(sidebarNavigation(page), '采购履约', '订单与任务排期');
  await planning.click();
  await page.waitForURL((url) => url.pathname === '/progress/schedule');
  await page.getByRole('heading', { name: '订单与任务排期', level: 1, exact: true }).waitFor();
  await planning.and(page.locator('[aria-current="page"]')).waitFor();
  const taskContext = await checkScheduleTaskContext({ page, manager, origin, out });
  return { store, excludedStore: 'yiling', po: finishedPo, stages: ['下单', '齐料', '生产', '交付'], plannedDelivery: '2026-11-26',
    restoredScale: 'month', todayScheduleLink: true, coordinatedLoad: true, rightRailReturnFocus: true, taskContext };
}

async function checkScheduleLoading(page: Page, out: string): Promise<void> {
  const isOrderLookup = (url: URL) => url.pathname === '/api/v1/lines'
    && url.searchParams.get('store') === store && url.searchParams.get('pageSize') === '200';
  const release = Promise.withResolvers<void>();
  const lookups: Promise<void>[] = [];
  const hold: Parameters<Page['route']>[1] = async (route) => {
    const resumed = release.promise.then(() => route.continue());
    lookups.push(resumed);
    await resumed;
  };
  await page.route(isOrderLookup, hold);
  try {
    const timetableRead = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/plan/schedule');
    const lookupStarted = page.waitForRequest((request) => isOrderLookup(new URL(request.url())));
    const [timetable] = await Promise.all([timetableRead, lookupStarted, page.reload()]);
    await timetable.finished();
    const results = page.getByRole('region', { name: '排期结果' });
    await results.getByRole('complementary', { name: '正在读取排期摘要' }).waitFor();
    await page.evaluate(() => new Promise<void>((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(() => resolve()))));
    assert.equal(await results.getAttribute('aria-busy'), 'true');
    assert.equal(await results.getByRole('region', { name: '排期甘特图' }).count(), 0, '排期时间轴等待同页的订单检索');
    assert.equal(await results.getByRole('region', { name: '排期订单', exact: true }).count(), 0);
    await page.screenshot({ path: join(out, 'procurement-schedule-loading.png'), animations: 'disabled' });
  } finally {
    release.resolve();
    try {
      await Promise.all(lookups);
    } finally {
      await page.unroute(isOrderLookup, hold);
    }
  }
}

async function checkScheduleWindow(page: Page, origin: URL, out: string) {
  await page.goto(new URL(`/progress/schedule?store=${store}&from=2026-11-23`, origin).href);
  const dateRange = page.locator('[aria-live="polite"]');
  const gantt = page.getByRole('region', { name: '排期甘特图' });
  const production = gantt.getByRole('button', { name: `${finishedName} · 生产 · 任务计划`, exact: false }).and(gantt.locator('.planning-interval'));
  const borderStyles = () => production.evaluate((bar) => {
    const css = getComputedStyle(bar);
    return [css.borderLeftStyle, css.borderRightStyle, css.borderTopStyle, css.borderBottomStyle];
  });
  await dateRange.and(page.getByText(/11-23 至 (?:2026-)?11-29$/u)).waitFor();
  await production.and(gantt.locator('[data-cut-start="true"]')).waitFor();
  assert.deepEqual(await borderStyles(), ['dashed', 'solid', 'solid', 'solid']);
  await page.getByRole('button', { name: '上一周', exact: true }).click();
  await dateRange.and(page.getByText(/11-16 至 (?:2026-)?11-22$/u)).waitFor();
  await production.and(gantt.locator('[data-cut-end="true"]')).waitFor();
  await gantt.getByRole('button', { name: `${finishedName} · 下单 ·`, exact: false }).and(gantt.locator('.weekly-gantt-point')).waitFor();
  assert.deepEqual(await borderStyles(), ['solid', 'dashed', 'solid', 'solid']);
  assert.equal(await page.getByText(/本周任务|本周排期/u).count(), 0);
  const desktop = page.viewportSize();
  assert.ok(desktop);
  await page.setViewportSize({ width: 320, height: 800 });
  await gantt.waitFor({ state: 'hidden' });
  await page.getByRole('region', { name: '排期结果' }).getByRole('button', { name: /下单/u }).first().waitFor();
  const orderSummary = page.getByRole('region', { name: '排期订单', exact: true });
  await orderSummary.getByRole('button', { name: `查看订单排期 ${finishedName}`, exact: true }).waitFor();
  const [listBox, summaryBox] = await Promise.all([
    page.getByRole('article', { name: '排期清单', exact: true }).boundingBox(), orderSummary.boundingBox(),
  ]);
  assert.ok(listBox && summaryBox && listBox.y + listBox.height <= summaryBox.y, '默认手机列表也应在清单后提供排期订单');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await page.screenshot({ path: join(out, 'procurement-schedule-320.png'), animations: 'disabled' });
  await orderSummary.screenshot({ path: join(out, 'procurement-schedule-orders-320.png'), animations: 'disabled' });
  await page.setViewportSize(desktop);
}

async function checkNarrowMonthAxis(page: Page, origin: URL) {
  const sourceContext = page.context();
  const browser = sourceContext.browser();
  assert.ok(browser);
  const phoneContext = await browser.newContext({
    storageState: await sourceContext.storageState(),
    viewport: { width: 320, height: 800 },
  });
  try {
    const phone = await phoneContext.newPage();
    await phone.clock.setFixedTime(new Date('2026-11-29T02:00:00+08:00'));
    const url = new URL('/progress/schedule?from=2026-11-29&scale=month&planDisplay=gantt', origin);
    await phone.goto(url.href);
    const gantt = phone.getByRole('region', { name: '排期甘特图' });
    const today = gantt.locator('time[datetime="2026-11-29"] .planning-axis-date');
    const end = gantt.locator('time[datetime="2026-11-30"] .planning-axis-date');
    await today.waitFor();
    await end.waitFor();
    const orders = phone.getByRole('complementary', { name: '排期摘要' }).getByRole('region', { name: '排期订单', exact: true });
    await orders.waitFor();
    const [chartBox, ordersBox] = await Promise.all([gantt.boundingBox(), orders.boundingBox()]);
    assert.ok(chartBox && ordersBox && chartBox.y + chartBox.height <= ordersBox.y, '手机上先读时间轴，再读排期订单');
    await gantt.evaluate((chart) => { chart.scrollLeft = chart.scrollWidth; });
    await today.scrollIntoViewIfNeeded();
    assert.equal(await today.evaluate((label) => {
      const rect = label.getBoundingClientRect();
      return document.elementFromPoint(rect.right - 1, rect.top + rect.height / 2) === label;
    }), true, '今天标签不能被相邻日期列盖住');
    const todayBounds = await today.boundingBox();
    const endBounds = await end.boundingBox();
    assert.ok(todayBounds && endBounds && endBounds.y + endBounds.height <= todayBounds.y, '窄屏月底应同时看清日期和今天');
    assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth), 320);
  } finally {
    await phoneContext.close();
  }
}

async function checkScheduleTaskContext({ page, manager, origin, out }: Scenario & { readonly page: Page; readonly manager: Page }) {
  const predecessor = '合成排期前置任务';
  const successor = '合成排期接续任务';
  const businessDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
  const monday = new Date(businessDay + 'T00:00:00Z');
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7) - 7);
  const predecessorStart = monday.toISOString().slice(0, 10);
  monday.setUTCDate(monday.getUTCDate() + 1);
  const predecessorEnd = monday.toISOString().slice(0, 10);
  monday.setUTCDate(monday.getUTCDate() + 1);
  const plannedEnd = monday.toISOString().slice(0, 10);
  const fromItemId = await createScheduleTask(page, origin, predecessor, predecessorStart, predecessorEnd);
  const toItemId = await createScheduleTask(page, origin, successor, predecessorEnd, plannedEnd);
  const dependency = await page.request.post(new URL('/api/v1/plan/work-item-dependencies', origin).href, { data: { fromItemId, toItemId } });
  assert.ok(dependency.ok(), '合成排期依赖 HTTP ' + dependency.status());
  for (const [id, status] of [[fromItemId, 'in_progress'], [fromItemId, 'blocked'], [toItemId, 'in_progress']]) {
    const response = await page.request.post(new URL(`/api/v1/plan/work-items/${id}/status`, origin).href, { data: { status } });
    assert.ok(response.ok(), '合成排期状态 HTTP ' + response.status());
  }

  await page.goto(new URL('/today?group=owner', origin).href);
  await page.getByRole('button', { name: predecessor, exact: true }).press('Enter');
  const blocked = page.getByRole('dialog', { name: new RegExp(predecessor) });
  await blocked.waitFor();
  assert.equal(new URL(page.url()).searchParams.get('drawer'), 'task:' + fromItemId);
  await blocked.getByRole('button', { name: /^关\s*闭$/u }).last().click();
  await blocked.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: successor, exact: true }).press('Enter');
  const drawer = page.getByRole('dialog', { name: new RegExp(successor) });
  const warning = drawer.getByText(`${predecessor}（计划完成 ${predecessorEnd}）仍阻塞`, { exact: false });
  await warning.waitFor();
  const todayUrl = page.url();
  assert.equal(new URL(todayUrl).searchParams.get('drawer'), 'task:' + toItemId);
  const scheduleLink = drawer.getByRole('link', { name: '在总排期查看此任务', exact: true });
  await scheduleLink.click();
  await page.waitForURL((url) => url.pathname === '/progress' && url.searchParams.get('view') === 'schedule'
    && url.searchParams.get('from') === plannedEnd && url.searchParams.get('drawer') === 'task:' + toItemId);
  await scheduleLink.waitFor({ state: 'hidden' });
  await warning.waitFor();
  const taskBar = page.getByRole('button', { name: new RegExp('^' + successor + '\\s'), includeHidden: true })
    .and(page.locator('.planning-interval'));
  await taskBar.waitFor();
  const warningId = await taskBar.getAttribute('aria-describedby');
  assert.ok(warningId);
  assert.match(await page.evaluate((id) => document.getElementById(id)?.textContent ?? '', warningId), new RegExp(predecessor, 'u'));
  await page.goBack();
  await page.waitForURL(todayUrl);
  await scheduleLink.waitFor();
  await warning.waitFor();
  const risk = await checkScheduleRisk({ manager, origin, out, predecessor, fromItemId, predecessorStart, plannedEnd });
  return { task: successor, predecessor, scheduleAnchor: plannedEnd, visibleInTimeline: true, restoredTodayContext: true, risk };
}

async function checkScheduleRisk({ manager, origin, out, predecessor, fromItemId, predecessorStart, plannedEnd }: Scenario & {
  readonly manager: Page; readonly predecessor: string; readonly fromItemId: string; readonly predecessorStart: string; readonly plannedEnd: string;
}) {
  const entry = new URL('/dashboard', origin);
  entry.search = new URLSearchParams({ view: 'project', preset: 'custom', from: predecessorStart, to: plannedEnd, lane: 'material' }).toString();
  const metrics = manager.getByRole('group', { name: '排期任务进度指标' });
  const widths = [1440, 320] as const;
  for (const width of widths) {
    await manager.setViewportSize({ width, height: 900 });
    const source = new URL(entry);
    source.searchParams.set('view', 'buyers');
    await manager.goto(source.href);
    await manager.goto(entry.href);
    await manager.waitForURL((url) => url.pathname === '/progress/schedule' && url.searchParams.get('lens') === 'risk');
    const migrated = new URL(manager.url());
    for (const key of ['preset', 'from', 'to', 'lane']) assert.equal(migrated.searchParams.get(key), entry.searchParams.get(key));
    const trail = manager.getByRole('navigation', { name: '当前位置' });
    await trail.getByText('管理看板', { exact: true }).waitFor();
    await trail.getByText('排期任务进度', { exact: true }).waitFor();
    await metrics.getByRole('button', { name: /^阻塞\s/u }).click();
    const riskDrawer = manager.getByRole('dialog', { name: '阻塞任务', exact: true });
    const riskTask = riskDrawer.getByRole('link', { name: predecessor, exact: true });
    await riskTask.waitFor();
    await manager.screenshot({ path: join(out, `schedule-risk-${width}.png`), animations: 'disabled' });
    const riskQuery = new URL(manager.url()).searchParams;
    assert.equal(riskQuery.get('lane'), 'material');
    riskQuery.sort();
    for (const action of ['return', 'close'] as const) {
      await riskTask.click();
      await manager.waitForURL((url) => url.searchParams.get('drawer') === 'task:' + fromItemId && url.searchParams.get('taskMode') === 'read');
      const task = manager.getByRole('dialog', { name: new RegExp(predecessor) });
      await task.getByText('阻塞', { exact: true }).waitFor();
      assert.equal(await task.getByRole('group', { name: '任务操作' }).count(), 0);
      const returnControl = action === 'close' ? task.locator('.ant-drawer-footer').getByRole('button', { name: '关闭', exact: true })
        : task.getByRole('link', { name: '返回排期任务进度', exact: true });
      await returnControl.click();
      await manager.waitForURL((url) => {
        const actual = new URLSearchParams(url.search);
        actual.sort();
        return url.pathname === '/progress/schedule' && actual.toString() === riskQuery.toString();
      });
      await riskTask.and(manager.locator(':focus')).waitFor();
    }
    await manager.goBack();
    await manager.waitForURL(source.href);
  }
  await manager.setViewportSize({ width: 1440, height: 900 });
  return { widths, taskId: fromItemId, sameTaskAsToday: true, selectionAndFocusRestored: true };
}

async function createScheduleTask(page: Page, origin: URL, title: string, plannedStart: string, plannedEnd: string) {
  const response = await page.request.post(new URL('/api/v1/plan/work-items', origin).href, {
    data: { subjectType: 'standalone', kind: 'task', title, plannedStart, plannedEnd },
  });
  assert.ok(response.ok(), '合成排期任务 HTTP ' + response.status());
  const result: unknown = await response.json();
  assert.ok(typeof result === 'object' && result !== null && 'workItemId' in result && typeof result.workItemId === 'string');
  return result.workItemId;
}

export async function checkProductDevelopment({ buyer, reviewer, buyerId, reviewerId, origin, out }: Scenario & {
  readonly buyer: Page;
  readonly reviewer: Page;
  readonly buyerId: string;
  readonly reviewerId: string;
}) {
  const projectId = randomUUID();
  const nodeId = randomUUID();
  const title = '合成新品研发';
  const node = '合成成品首批入仓';
  const required = '2026-11-23';
  const promised = '2026-11-24';
  const evidence = '合成供应商回复，首批周二到仓';
  await seedDevelopment(reviewer, origin, 'projects', { id: projectId, title, store, productLeadUserId: reviewerId });
  await seedDevelopment(reviewer, origin, 'nodes', {
    id: nodeId, projectId, title: node, destination: 'finished_to_warehouse',
    plannedStart: '2026-11-19', plannedEnd: required, ownerUserId: reviewerId, buyerUserId: buyerId,
  });
  await buyer.goto(new URL('/progress?store=' + store, origin).href);
  const menu = sidebarNavigation(buyer);
  await sidebarRoot(menu);
  await menu.getByRole('link', { name: '新品开发', exact: true }).click();
  await buyer.waitForURL(new URL('/progress/development?store=' + store, origin).href);
  await buyer.getByRole('link', { name: `打开项目 ${title}`, exact: true }).click();
  await buyer.getByRole('region', { name: '节点看板', exact: true }).getByRole('button', { name: node, exact: true }).click();
  const detail = buyer.getByRole('dialog', { name: new RegExp(node, 'u') });
  await detail.getByText('项目要求日 ' + required, { exact: true }).first().waitFor();
  await detail.getByRole('button', { name: '记录采购回复', exact: true }).click();
  const reply = buyer.getByRole('dialog', { name: '记录采购回复', exact: true });
  await fillDate(reply.getByLabel('供应商承诺日期', { exact: true }), promised);
  await reply.getByLabel('回复和凭据', { exact: true }).fill(evidence);
  await reply.getByRole('button', { name: '保存采购回复', exact: true }).click();
  await detail.getByText(evidence, { exact: true }).waitFor();
  await reviewer.goto(buyer.url());
  const reviewDetail = reviewer.getByRole('dialog', { name: new RegExp(node, 'u') });
  await reviewDetail.getByText('供应商承诺日 ' + promised, { exact: false }).waitFor();
  await reviewDetail.getByText(evidence, { exact: true }).waitFor();
  await linkDevelopmentOrder(reviewer, reviewDetail);
  const oa = reviewDetail.getByRole('link', { name: 'OA XPKA(CN)9901', exact: true });
  await oa.waitFor();
  assert.equal(await reviewDetail.getByRole('link', { name: materialAction, exact: true }).count(), 0);
  await reviewer.reload();
  await oa.waitFor();
  await reviewDetail.getByText(evidence, { exact: true }).waitFor();
  await reviewer.screenshot({ path: join(out, 'procurement-development.png'), animations: 'disabled' });
  const procurement = await checkDevelopmentProcurement({ buyer, reviewer, buyerId, reviewerId, projectId, origin, out });
  return { project: title, node, required, promised, evidence, linkedPo: finishedPo, linkedOa: 'XPKA(CN)9901', procurement };
}

async function linkDevelopmentOrder(page: Page, detail: Locator, materialPo?: string) {
  await detail.getByRole('button', { name: '关联正式订单', exact: true }).click();
  const link = page.getByRole('dialog', { name: '关联正式订单', exact: true });
  await link.getByLabel('搜索 OA 编号', { exact: true }).fill('9901');
  await link.getByRole('button', { name: '查找订单', exact: true }).click();
  const choices = link.getByRole('combobox');
  await select(choices.first(), page, new RegExp(finishedPo));
  if (materialPo !== undefined) {
    await select(choices.last(), page, new RegExp(materialPo));
  }
  await link.getByRole('button', { name: '确认关联', exact: true }).click();
  await link.waitFor({ state: 'hidden' });
}

const packagingNode = '合成瓶盖包装到厂';
const designNode = '合成瓶盖设计稿确认';
const materialAction = '查看关联子件采购单';
const developmentStart = '2026-11-20';
const developmentRequired = '2026-11-24';

async function checkDevelopmentProcurement({ buyer, reviewer, buyerId, reviewerId, projectId, origin, out }: Scenario & {
  readonly buyer: Page; readonly reviewer: Page; readonly buyerId: string; readonly reviewerId: string; readonly projectId: string;
}) {
  const packageId = randomUUID();
  const assignment = { projectId, plannedStart: developmentStart, plannedEnd: developmentRequired, ownerUserId: reviewerId };
  await seedDevelopment(reviewer, origin, 'nodes', {
    ...assignment, id: packageId, title: packagingNode, destination: 'packaging_to_factory', buyerUserId: buyerId,
  });
  await seedDevelopment(reviewer, origin, 'nodes', {
    ...assignment, id: randomUUID(), title: designNode, destination: 'other', buyerUserId: null,
  });
  const source = new URL('/progress/development', origin);
  source.search = new URLSearchParams({ store, developmentProject: projectId, developmentPeriod: 'month', developmentMonth: '2026-11' }).toString();
  await reviewer.goto(source.href);
  await reviewer.getByRole('button', { name: packagingNode, exact: true }).click();
  const packageDetail = reviewer.getByRole('dialog', { name: new RegExp(packagingNode, 'u') });
  await packageDetail.getByText('尚未关联正式订单', { exact: true }).waitFor();
  assert.equal(await packageDetail.getByRole('link', { name: materialAction, exact: true }).count(), 0);
  await linkDevelopmentOrder(reviewer, packageDetail, developmentMaterialPo);
  await packageDetail.getByRole('link', { name: materialAction, exact: true }).waitFor();
  const listing = await buyer.request.get(new URL(`/api/v1/lines?store=${store}&pageSize=200`, origin).href);
  assert.ok(listing.ok(), await listing.text());
  const { items }: { items: readonly { id: string; nameRaw: string; po: { poRaw: string } }[] } = await listing.json();
  const finished = items.find((item) => item.po.poRaw === finishedPo && item.nameRaw === finishedName);
  assert.ok(finished);

  const desktop = await visitDevelopmentNodes({ page: buyer, source, packageId, finishedId: finished.id, out, useTouch: false });
  const browser = buyer.context().browser();
  assert.ok(browser);
  const mobile = await browser.newContext({
    viewport: { width: 320, height: 667 }, isMobile: true, hasTouch: true, storageState: await buyer.context().storageState(),
  });
  try {
    const page = await mobile.newPage();
    page.setDefaultTimeout(15_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('response', (response) => {
      const path = new URL(response.url()).pathname;
      if (path.startsWith('/api/v1/') && response.status() >= 400) errors.push(`${response.status()} ${path}`);
    });
    const phone = await visitDevelopmentNodes({ page, source, packageId, finishedId: finished.id, out, useTouch: true });
    assert.deepEqual(errors, [], '手机节点往返应无额外的 API 错误或页面异常');
    return { materialPo: developmentMaterialPo, desktop, phone };
  } finally {
    await mobile.close();
  }
}

async function visitDevelopmentNodes({ page, source, packageId, finishedId, out, useTouch }: {
  readonly page: Page; readonly source: URL; readonly packageId: string; readonly finishedId: string; readonly out: string; readonly useTouch: boolean;
}) {
  const requests: URL[] = [];
  const watch = (request: Request) => {
    const url = new URL(request.url());
    if (url.origin === source.origin && url.pathname.startsWith('/api/v1/') && request.method() === 'GET') requests.push(url);
  };
  const paint = () => page.evaluate(() => new Promise<void>((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => done()))));
  const activate = (target: Locator) => useTouch ? target.tap() : target.press('Enter');
  const close = (drawer: Locator) => useTouch ? drawer.getByRole('button', { name: /^(关闭|Close)$/u }).tap() : page.keyboard.press('Escape');
  const node = (title: string) => page.getByRole('region', { name: '节点看板', exact: true }).getByRole('button', { name: title, exact: true });
  const dialog = (title: string) => page.getByRole('dialog', { name: new RegExp(title, 'u') });
  page.on('request', watch);
  try {
    await page.goto(source.href);
    const design = dialog(designNode);
    await activate(node(designNode));
    await design.getByText('此节点在项目内跟进', { exact: true }).waitFor();
    assert.equal(await design.locator('a[href^="/lines/"]').count(), 0);
    await close(design);
    await design.waitFor({ state: 'hidden' });
    await node(designNode).and(page.locator(':focus')).waitFor();
    assertDevelopmentDrawer(page.url(), source, null);
    await paint();
    assert.deepEqual(developmentDetailReads(requests), [], '打开项目与设计稿节点时不读取订单详情');
    const beforePackage = requests.length;

    const packaging = dialog(packagingNode);
    await activate(node(packagingNode));
    await packaging.getByText('包材到加工厂', { exact: false }).first().waitFor();
    await packaging.getByText('计划开始 ' + developmentStart, { exact: true }).first().waitFor();
    await packaging.getByText('项目要求日 ' + developmentRequired, { exact: true }).first().waitFor();
    const order = packaging.getByRole('link', { name: materialAction, exact: true });
    await order.waitFor();
    assert.match(await order.ariaSnapshot(), new RegExp(materialAction, 'u'));
    const bounds = await developmentLinkBounds(page, order);
    await page.screenshot({ path: join(out, `development-packaging-${useTouch ? 320 : 1440}.png`), animations: 'disabled' });
    if (useTouch) {
      assert.ok(bounds.width >= 44 && bounds.height >= 44);
      assert.equal(Math.round((await packaging.boundingBox())?.width ?? 0), 320);
    }
    const sourceDrawer = page.url();
    assertDevelopmentDrawer(sourceDrawer, source, packageId);
    await packaging.getByRole('link', { name: 'OA XPKA(CN)9901', exact: true }).waitFor();
    const parentOrder = new URL(await packaging.getByRole('link', { name: 'OA XPKA(CN)9901', exact: true }).getAttribute('href') ?? '', source);
    assert.equal(decodeURIComponent(parentOrder.pathname), '/lines/' + finishedId);
    assert.equal(parentOrder.searchParams.get('store'), store);
    if (!useTouch) {
      for (let count = 0; count < 6 && await order.and(page.locator(':focus')).count() === 0; count += 1) await page.keyboard.press('Tab');
      await order.and(page.locator(':focus')).waitFor();
    }
    await paint();
    assert.deepEqual(developmentDetailReads(requests.slice(beforePackage)), [], '主动点击前，打开节点和聚焦入口均不读取订单详情');
    const beforeLookup = requests.length;
    await activate(order);
    const heading = page.getByRole('heading', { name: developmentMaterialPo, level: 1, exact: true });
    await heading.waitFor();
    assertDevelopmentTarget(page, requests.slice(beforeLookup));
    const requested = requests.length;
    await activate(page.getByRole('link', { name: '返回新品开发', exact: true }));
    await page.waitForURL(sourceDrawer);
    assertDevelopmentDrawer(page.url(), source, packageId);
    await order.and(page.locator(':focus')).waitFor();
    await paint();
    assert.deepEqual(developmentDetailReads(requests.slice(requested)), [], '返回原节点时不重新读取订单详情');
    const returned = requests.length - requested;
    if (!useTouch) {
      const beforeBrowserLookup = requests.length;
      await page.keyboard.press('Enter');
      await heading.waitFor();
      assertDevelopmentTarget(page, requests.slice(beforeBrowserLookup));
      const beforeBrowserReturn = requests.length;
      await page.goBack();
      await page.waitForURL(sourceDrawer);
      await order.and(page.locator(':focus')).waitFor();
      assertDevelopmentDrawer(page.url(), source, packageId);
      await paint();
      assert.deepEqual(developmentDetailReads(requests.slice(beforeBrowserReturn)), [], '浏览器后退时不重新读取订单详情');
    }
    const beforeClose = requests.length;
    await close(packaging);
    await packaging.waitFor({ state: 'hidden' });
    await node(packagingNode).and(page.locator(':focus')).waitFor();
    assertDevelopmentDrawer(page.url(), source, null);
    await paint();
    assert.deepEqual(developmentDetailReads(requests.slice(beforeClose)), []);
    const restored = new URL(page.url()).searchParams;
    return { project: restored.get('developmentProject'), period: restored.get('developmentMonth'),
      design: designNode, packaging: packagingNode, browserBack: !useTouch, viewport: page.viewportSize(),
      apiRequests: { projectAndDesign: beforePackage, packaging: beforeLookup - beforePackage, order: requested - beforeLookup, returnToNode: returned },
      unrelatedOrderDetails: 0 };
  } finally {
    page.off('request', watch);
  }
}

async function developmentLinkBounds(page: Page, link: Locator) {
  const target = await link.elementHandle();
  assert.ok(target);
  try {
    await page.waitForFunction((element) => {
      const bounds = element.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0 || bounds.left < 0 || bounds.top < 0
        || bounds.right > window.innerWidth || bounds.bottom > window.innerHeight) return false;
      const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
      return hit !== null && element.contains(hit);
    }, target);
  } finally {
    await target.dispose();
  }
  const bounds = await link.boundingBox();
  assert.ok(bounds);
  return bounds;
}

function assertDevelopmentDrawer(location: string, source: URL, packageId: string | null): void {
  const address = new URL(location);
  assert.equal(address.pathname, source.pathname);
  for (const key of ['store', 'developmentProject', 'developmentPeriod', 'developmentMonth']) {
    assert.equal(address.searchParams.get(key), source.searchParams.get(key), key);
  }
  assert.equal(address.searchParams.get('developmentNode'), packageId);
  if (packageId === null) assert.equal(address.searchParams.has('developmentNodeProject'), false);
}

function assertDevelopmentTarget(page: Page, requests: readonly URL[]): void {
  const target = new URL(page.url());
  assert.equal(decodeURIComponent(target.pathname), '/lines/' + developmentMaterialId);
  assert.equal(target.searchParams.get('store'), store);
  assert.deepEqual([...new Set(developmentDetailReads(requests).map(decodeURIComponent))], [developmentMaterialId]);
  const material = requests.filter((request) => decodeURIComponent(request.pathname) === '/api/v1/lines/' + developmentMaterialId);
  assert.ok(material.length > 0 && material.every((request) => request.searchParams.get('store') === store));
}

function developmentDetailReads(requests: readonly URL[]) {
  return requests.flatMap((request) => {
    const id = /^\/api\/v1\/lines\/([^/]+)(?:\/(?:timeline|factory-link))?$/u.exec(request.pathname)?.[1];
    return id === undefined || id === 'summary' || id === 'owner-options' ? [] : [id];
  });
}

export async function checkManagementMeeting({ page, origin, out, materialPo }: Scenario & {
  readonly page: Page;
  readonly materialPo: string;
}) {
  const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format();
  const monday = new Date(today + 'T00:00:00.000Z');
  monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
  const weekStart = monday.toISOString().slice(0, 10);
  const meetingUrl = new URL('/api/v1/dashboard/management-meeting', origin);
  meetingUrl.search = new URLSearchParams({ store, weekStart }).toString();
  const emptyUrl = new URL(meetingUrl);
  emptyUrl.searchParams.set('store', 'yiling');
  assert.deepEqual((await readManagementMeeting(page, emptyUrl)).materials, []);
  const meeting = await readManagementMeeting(page, meetingUrl);
  const material = meeting.materials.find(({ poRef }) => poRef === materialPo);
  assert.ok(material, `周会读不到采购事项 ${materialPo}`);
  assert.equal(material.orderedQty, 200_000);
  assert.equal(material.sourceReportedQty, 158_000);
  assert.equal(material.sourceReportedGap, 42_000);
  assert.equal(material.unit, null);
  for (const name of ['测试成品水', '测试成品乳']) {
    assert.ok(material.affectedFinished.some((item) => item.name === name && item.oaRef === 'XPKA(CN)9901'));
  }

  const owner = meeting.owners.find(({ name }) => name === '采购甲');
  assert.ok(owner);
  const decision = '合成周会决定，先核实盖子到厂单';
  const criteria = '回查合成运输单与到厂签收';
  const evidence = '合成签收单已核对';
  const decisionUrl = new URL(meetingUrl.pathname + '/decisions', origin);
  const recorded = await page.request.post(decisionUrl.href, {
    data: { store, weekStart, materialLineId: material.materialLineId, ownerId: owner.id, decision, completionCriteria: criteria, dueDate: weekStart },
  });
  assert.ok(recorded.ok(), `记录周会决定 HTTP ${recorded.status()}: ${await recorded.text()}`);
  const saved: ManagementDecision = await recorded.json();
  await assertMeetingDecision({ page, url: meetingUrl, id: saved.id, criteria, evidence: null });

  const generated = await page.request.post(new URL('/api/v1/reports/weekly', origin).href, { data: { weekStart } });
  assert.ok(generated.ok(), `生成全店周报 HTTP ${generated.status()}: ${await generated.text()}`);
  const report: WeeklyReport = await generated.json();
  assert.equal(report.weekStart, weekStart);
  const reportPath = '/reports/' + encodeURIComponent(report.id);
  const completeUrl = new URL(decisionUrl.pathname + '/' + encodeURIComponent(saved.id) + '/complete', origin);
  const completed = await page.request.post(completeUrl.href, { data: { evidence } });
  assert.ok(completed.ok(), `登记周会决定完成 HTTP ${completed.status()}: ${await completed.text()}`);
  await assertMeetingDecision({ page, url: meetingUrl, id: saved.id, criteria, evidence });

  await page.goto(new URL(reportPath, origin).href);
  await page.getByRole('heading', { name: '管理周会 · 达肤妍', exact: true }).waitFor();
  const record = page.getByRole('row').filter({ hasText: decision });
  await record.getByText('待完成', { exact: true }).waitFor();
  await record.getByText(criteria, { exact: true }).waitFor();
  assert.equal(await record.getByText(evidence, { exact: false }).count(), 0);
  await page.screenshot({ path: join(out, 'procurement-frozen-weekly.png'), animations: 'disabled' });
  return { store, weekStart, materialPo, ordered: material.orderedQty, sourceReported: material.sourceReportedQty,
    sourceReportedGap: material.sourceReportedGap, decision, currentCompletion: evidence, frozenReport: reportPath };
}

async function readManagementMeeting(page: Page, url: URL): Promise<ManagementMeeting> {
  const response = await page.request.get(url.href);
  assert.ok(response.ok(), `读取周会 HTTP ${response.status()}: ${await response.text()}`);
  return response.json();
}

async function assertMeetingDecision({ page, url, id, criteria, evidence }: {
  readonly page: Page;
  readonly url: URL;
  readonly id: string;
  readonly criteria: string;
  readonly evidence: string | null;
}) {
  const meeting = await readManagementMeeting(page, url);
  const record = meeting.decisions.find((item) => item.id === id);
  assert.ok(record, `读不到已保存的周会决定 ${id}`);
  assert.equal(record.completionCriteria, criteria);
  if (evidence === null) assert.equal(record.completion, null);
  else {
    assert.equal(record.completion?.evidence, evidence);
    assert.equal(record.completion?.by.name, '管理层甲');
  }
}

export async function checkDirectorHome({ page, buyer, lead, origin, out, materialPo, weekStart, warehouse }: Scenario & {
  readonly page: Page;
  readonly buyer: Page;
  readonly lead: Page;
  readonly materialPo: string;
  readonly weekStart: string;
  readonly warehouse: string;
}) {
  const params = new URLSearchParams({ store, weekStart });
  const source = await page.request.get(new URL(`/api/v1/dashboard/management-meeting?${params}`, origin).href);
  assert.ok(source.ok());
  const meeting: { readonly materials: readonly { readonly poRef: string | null; readonly materialLineId: string }[] } = await source.json();
  const material = meeting.materials.find(({ poRef }) => poRef === materialPo);
  assert.ok(material);
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const seeded = await buyer.request.post(new URL(`/api/v1/lines/${material.materialLineId}/batches`, origin).href, {
    data: { plannedQty: 50, receiverPartyId: warehouse, dateBuyerConfirmed: yesterday },
  });
  assert.ok(seeded.ok(), `总监首页合成逾期批次 HTTP ${seeded.status()}: ${await seeded.text()}`);

  const home = new URL('/home', origin).href;
  await page.goto(home);
  await page.getByText(/^\*数据截止 \d{4}-\d{2}-\d{2}$/u).waitFor();
  assert.equal(await page.getByRole('banner').getByText(/采购订单总表|数据截止/u).count(), 0);
  await checkDirectorRegister({ page, materialPo });
  await checkDirectorProjects(page);
  await checkDirectorReload(page, home);
  const arrivalGroups = await checkDirectorLayout({ page, home, out });
  const scope = page.getByRole('group', { name: '店铺范围' });
  await scope.getByRole('radio', { name: '合成新品牌' }).click();
  await page.getByRole('region', { name: '新品开发进度' }).getByRole('button', { name: '合成新品牌试产项目' }).waitFor();
  await page.getByRole('group', { name: '事项概览' }).getByRole('button', { name: /进行中事项.*0 *件/ }).waitFor();
  await checkDirectorProjectLink(page, '合成新品牌', 1);
  await buyer.goto(new URL('/progress/development?developmentSource=home', origin).href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。' }).waitFor();
  await scope.getByRole('radio', { name: otherStoreName }).click();
  await page.getByText('当前店铺没有新品排期记录', { exact: true }).waitFor();
  await scope.getByRole('radio', { name: storeName }).click();
  await page.getByRole('region', { name: '新品项目分工' }).getByRole('button', { name: /第 4 名/u }).waitFor();
  await checkDirectorProjectLink(page, storeName);
  await lead.goto(home);
  await lead.getByRole('region', { name: '新品开发进度' }).waitFor();
  assert.equal((await buyer.request.get(new URL('/api/v1/dashboard/director/schedule', origin).href)).status(), 403);
  await page.goto(home);
  await checkDirectorPhone({ page, out });
  return { home: '/home', projectRankDrill: true, projectListMatchesHome: true, reloadResetsHome: true,
    orderPreviewReturnsHome: true, arrivalGroups, newBrand: true, phoneWidths: [390, 320], emptyStore: otherStoreName };

}

async function checkDirectorRegister({ page, materialPo }: { readonly page: Page; readonly materialPo: string }) {
  assert.equal(await page.getByRole('navigation', { name: '可用功能', exact: true }).count(), 0);
  const sidebar = sidebarNavigation(page);
  await (await sidebarLink(sidebar, '采购履约', '管理看板')).waitFor();
  await sidebar.getByRole('button', { name: '返回主导航', exact: true }).click();
  await sidebar.getByRole('button', { name: '产品档案', exact: true }).waitFor();
  const metrics = page.getByRole('group', { name: '事项概览' });
  const risk = metrics.getByRole('button', { name: /^交期风险/ });
  const position = await risk.boundingBox();
  assert.ok(position && position.y < 500, '总监在首屏看到交期风险');
  const legacyRisk = new URL(page.url());
  legacyRisk.searchParams.set('view', 'risk');
  await page.goto(legacyRisk.href);
  const table = page.getByRole('region', { name: '事项跟踪明细' });
  await table.getByRole('heading', { name: '事项跟踪明细', exact: true }).waitFor();
  assert.equal(await table.getByRole('combobox', { name: '事项范围' }).count(), 0);
  const owner = table.getByRole('combobox', { name: '筛选采购负责人' });
  const originalCount = await table.getByRole('status').innerText();
  const search = table.getByRole('textbox', { name: '搜索事项' });
  assert.equal(await search.count(), 0);
  const before = await owner.boundingBox();
  await table.getByRole('button', { name: '展开事项搜索' }).click();
  await search.and(page.locator(':focus')).waitFor();
  await page.waitForFunction((x) => (document.querySelector('[aria-label="筛选采购负责人"]')?.getBoundingClientRect().x ?? Infinity) < x - 16, before?.x ?? 0);
  await search.fill(materialPo);
  const first = table.getByRole('row').filter({ hasText: materialPo }).first();
  await first.getByText('已逾期', { exact: true }).waitFor();
  const product = first.getByRole('button').first();
  await product.click();
  const drawer = page.getByRole('dialog');
  await drawer.getByRole('heading', { name: '交期与风险' }).waitFor();
  await drawer.getByRole('heading', { name: '订单信息' }).waitFor();
  await drawer.getByRole('heading', { name: '关联成品' }).waitFor();
  await drawer.getByText('采购负责人', { exact: true }).waitFor();
  const orderLink = drawer.getByRole('link', { name: '打开订单跟进记录' });
  const preview = new URL(page.url());
  assert.equal(preview.searchParams.get('drawer'), 'order');
  await orderLink.click();
  await page.getByRole('link', { name: '返回首页', exact: true }).click();
  await page.waitForURL(preview.href);
  await orderLink.and(page.locator(':focus')).waitFor();
  const desktop = page.viewportSize();
  assert.ok(desktop);
  await page.setViewportSize({ width: 390, height: 740 });
  await orderLink.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await product.and(page.locator(':focus')).waitFor();
  await page.setViewportSize(desktop);
  await search.fill('不存在的合成订单');
  await table.getByText('当前条件没有匹配事项', { exact: true }).waitFor();
  await search.press('Escape');
  await table.getByRole('button', { name: '展开事项搜索' }).and(page.locator(':focus')).waitFor();
  assert.equal(await search.count(), 0);
  await table.getByRole('status').and(page.getByText(originalCount, { exact: true })).waitFor();
  await table.getByRole('columnheader', { name: /^交期/u }).click();
  await table.locator('th[aria-sort="ascending"]').waitFor();
}

async function checkDirectorProjects(page: Page) {
  const search = page.getByRole('button', { name: '搜索单号、品名、供应商' });
  const account = page.locator('header button[aria-expanded]').last();
  const left = await search.boundingBox();
  const right = await account.boundingBox();
  assert.ok(left && right && right.x >= left.x + left.width);
  const ranking = page.getByRole('region', { name: '新品项目分工' });
  const first = ranking.getByRole('button', { name: '第 1 名 · 项目经理 01 · 3 个项目' });
  await first.click();
  const list = page.getByRole('dialog', { name: '项目经理 01 · 负责项目' });
  await list.getByText('共 3 个项目', { exact: true }).waitFor();
  await list.getByRole('textbox', { name: '搜索负责项目' }).fill('保湿');
  await list.getByText('共 1 个项目', { exact: true }).waitFor();
  await list.getByRole('button', { name: '合成保湿面膜' }).click();
  const detail = page.getByRole('dialog', { name: '合成保湿面膜' });
  await detail.getByText('BOM表搭建情况').waitFor();
  await detail.getByText('核对样品反馈').waitFor();
  await page.keyboard.press('Escape');
  await detail.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  const remaining = ranking.getByRole('group', { name: '其他项目对接人', exact: true });
  const pages = ranking.getByRole('navigation', { name: '新品项目分工分页', exact: true });
  assert.equal(await remaining.getByRole('button').count(), 5);
  await remaining.getByRole('button', { name: /^第 8 名/u }).waitFor();
  await pages.getByTitle('4', { exact: true }).click();
  await first.waitFor();
  assert.equal(await remaining.getByRole('button', { name: /^第 4 名/u }).count(), 0);
  await ranking.getByRole('button', { name: /第 20 名/u }).click();
  await page.getByRole('dialog').getByText('共 1 个项目', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await page.getByRole('group', { name: '店铺范围' }).getByRole('radio', { name: storeName, exact: true }).click();
  await remaining.getByRole('button', { name: /^第 4 名/u }).waitFor();
  assert.equal(await remaining.getByRole('button').count(), 5);
}

async function checkDirectorProjectLink(page: Page, brand: string, expectedCount?: number) {
  const card = page.getByRole('region', { name: '新品开发进度' });
  const entry = card.getByRole('link', { name: /^查看全部 \d+ 个$/u });
  const count = Number((await entry.innerText()).match(/\d+/u)?.[0]);
  assert.ok(count > 0);
  if (expectedCount !== undefined) assert.equal(count, expectedCount);
  const home = page.url();
  await entry.press('Enter');
  await page.waitForURL((url) => url.pathname === '/progress/development' && url.searchParams.get('developmentSource') === 'home');
  await page.getByRole('heading', { name: '新品开发', level: 1, exact: true }).waitFor();
  await page.getByRole('heading', { name: '首页新品排期 · ' + brand }).waitFor();
  await page.getByRole('status').and(page.getByText(`共 ${count} 个项目`, { exact: true })).waitFor();
  assert.equal(await page.getByRole('dialog').count(), 0);
  await page.goBack();
  await page.waitForURL(home);
  await entry.and(page.locator(':focus')).waitFor();
}

async function checkDirectorReload(page: Page, home: string) {
  await page.goto(home + '?store=dafuyan&view=risk&owner=unassigned&signal=overdue&q=合成&sort=date&order=descend&page=2&drawer=risk&acceptance=home#current');
  await page.getByRole('dialog', { name: '交期风险', exact: true }).waitFor();
  await page.reload();
  await page.waitForURL(home + '?acceptance=home#current');
  const table = page.getByRole('region', { name: '事项跟踪明细' });
  await page.getByRole('group', { name: '事项概览' })
    .getByRole('button', { name: /^进行中事项/u, pressed: true }).waitFor();
  await table.getByText(/^进行中事项 · \d+ 件$/u).waitFor();
  assert.equal(await table.getByRole('textbox', { name: '搜索事项' }).count(), 0);
  assert.equal(await table.locator('th[aria-sort]').count(), 0);
  assert.equal(await page.getByRole('dialog').count(), 0);
  const all = page.getByRole('group', { name: '店铺范围' }).getByRole('radio', { name: '全部店铺' });
  assert.equal(await all.isChecked(), true);
  await all.press('ArrowRight');
  await page.getByRole('radio', { name: storeName }).and(page.locator(':checked')).waitFor();
}

async function checkDirectorLayout({ page, home, out }: { readonly page: Page; readonly home: string; readonly out: string }) {
  const schedulePath = '/api/v1/dashboard/director/schedule';
  const [session, schedule] = await Promise.all([
    page.request.get(new URL('/api/v1/meta/session', home).href),
    page.request.get(new URL(schedulePath, home).href),
  ]);
  assert.ok(session.ok(), `首页业务日 HTTP ${session.status()}`);
  assert.ok(schedule.ok(), `首页新品排期 HTTP ${schedule.status()}`);
  const { businessDate }: { readonly businessDate: string } = await session.json();
  const data: { readonly brands: readonly string[]; readonly projects: readonly DirectorProject[] } = await schedule.json();
  const year = Number(businessDate.slice(0, 4));
  const nextMonthIndex = Number(businessDate.slice(5, 7));
  const dated = data.projects.filter(({ brand, arrival }) => brand === storeName && /^\d{4}[-/.]/u.test(arrival)).slice(0, 5);
  assert.equal(dated.length, 5, '合成新品排期需要至少五个带日期的项目');
  const dates = new Map(dated.map(({ row }, index) => [row, new Date(Date.UTC(year, nextMonthIndex + index, 15)).toISOString().slice(0, 10)]));
  const projects = data.projects.map((project) => {
    const arrival = dates.get(project.row);
    return project.brand === storeName && arrival !== undefined ? { ...project, arrival } : project;
  });
  const isSchedule = (url: URL) => url.pathname === schedulePath;
  const spreadMonths = (route: Route) => route.fulfill({ json: { ...data, projects } });
  await page.route(isSchedule, spreadMonths);
  let groupCount: number;
  try {
    await page.goto(home);
    groupCount = await checkDirectorViewport(page);
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: join(out, 'director-home.png'), animations: 'disabled', fullPage: true });
  } finally {
    await page.unroute(isSchedule, spreadMonths);
  }
  await page.goto(home);
  return groupCount;
}

async function checkDirectorViewport(page: Page) {
  await page.getByRole('group', { name: '事项概览' }).getByRole('button', { name: /^进行中事项/u, pressed: true }).waitFor();
  const shops = page.getByRole('group', { name: '店铺范围' });
  const cutoff = page.locator('.director-store-filters').getByText(/^\*数据截止/u);
  const lastBrand = shops.getByRole('radio').last();
  const dev = page.getByRole('region', { name: '新品开发进度' });
  const months = dev.getByRole('group', { name: '按预计入仓月份查看新品' }).getByRole('button');
  await months.first().waitFor();
  const groupCount = await months.count();
  assert.ok(groupCount >= 5, `预计入仓分布至少需要五个分组，实际 ${groupCount} 个`);
  const rank = page.getByRole('region', { name: '新品项目分工' });
  const board = page.locator('.director-board');
  const trackingRows = page.getByRole('region', { name: '事项跟踪明细' }).locator('tbody tr[data-row-key]');
  await trackingRows.first().waitFor();
  assert.equal(await trackingRows.count(), 10);
  for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => resolve())));
    });
    const [brand, date, title, caption] = await Promise.all([
      lastBrand.boundingBox(), cutoff.boundingBox(),
      rank.getByText('新品项目分工', { exact: true }).boundingBox(),
      rank.getByText('按项目对接人负责的新品数量排行', { exact: true }).boundingBox(),
    ]);
    assert.ok(date && brand && date.x >= brand.x + brand.width && date.y < brand.y + brand.height && brand.y < date.y + date.height,
      `店铺筛选和截止日期应同行。宽度 ${viewport.width}，位置 ${JSON.stringify({ brand, date })}`);
    assert.ok(title && caption && Math.abs(title.x - caption.x) < 1 && caption.y >= title.y + title.height,
      `排行口径应与标题左边对齐并显示在下方。宽度 ${viewport.width}，位置 ${JSON.stringify({ title, caption })}`);
    const layout = await board.evaluate((element) => {
      const bounds = (selector: string) => {
        const rect = element.querySelector(selector)?.getBoundingClientRect();
        return rect && rect.width > 0 && rect.height > 0
          ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null;
      };
      return {
        metrics: bounds('.director-metrics'),
        projects: bounds('section[aria-label="新品开发进度"] > .ant-card'),
        tracking: bounds('section[aria-label="事项跟踪明细"] > .ant-card'),
        firstItem: bounds('section[aria-label="事项跟踪明细"] tbody button'),
        staff: bounds('section[aria-label="新品项目分工"] > .ant-card'),
      };
    });
    const { metrics, projects, tracking, firstItem, staff } = layout;
    const geometry = `视口 ${viewport.width}×${viewport.height}，位置 ${JSON.stringify(layout)}`;
    assert.ok(metrics && projects && tracking && firstItem && staff, `首页布局区域应显示。${geometry}`);
    assert.ok(metrics.bottom <= tracking.top && Math.abs(metrics.left - tracking.left) < 1 && Math.abs(metrics.right - projects.right) < 1,
      `事项概览横跨两列并显示在上方。${geometry}`);
    assert.ok(tracking.right <= projects.left && Math.abs(tracking.top - projects.top) < 1, `事项跟踪居左并与新品开发顶边对齐。${geometry}`);
    assert.ok(firstItem.top >= tracking.top && firstItem.bottom <= viewport.height, `首条事项在桌面首屏可见。${geometry}`);
    assert.ok(projects.bottom <= staff.top && Math.abs(projects.left - staff.left) < 1, `新品分工在新品开发下方。${geometry}`);
    assert.ok(Math.abs(tracking.bottom - staff.bottom) < 1, `两列底边应对齐。${geometry}`);
    for (const list of [dev.locator('.director-arrival-rows'), rank.getByLabel('其他项目对接人')]) {
      const height = await list.evaluate(({ clientHeight, scrollHeight }) => ({ clientHeight, scrollHeight }));
      assert.ok(height.clientHeight > 0 && height.scrollHeight <= height.clientHeight + 1,
        `新品列表应完整展开并随页面滚动。${geometry} 列表高度 ${JSON.stringify(height)}`);
    }
  }
  await months.last().and(dev.getByRole('button', { name: '月份待确认 · 2 个产品', exact: true })).click();
  const drawer = page.getByRole('dialog', { name: '月份待确认' });
  await drawer.getByText('共 2 个项目').waitFor();
  await drawer.getByRole('button', { name: 'BOM 表 · 已完成 2 个' }).click();
  await drawer.getByRole('button', { name: '合成排期产品 24' }).click();
  await page.getByRole('dialog', { name: '合成排期产品 24' }).getByText('待分配', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: '合成排期产品 24' }).waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  return groupCount;
}

async function checkDirectorPhone({ page, out }: { readonly page: Page; readonly out: string }) {
  const metrics = page.getByRole('group', { name: '事项概览' });
  const tracking = page.getByRole('region', { name: '事项跟踪明细' });
  const firstItem = tracking.getByRole('row').nth(1).getByRole('button').first();
  const projects = page.getByRole('region', { name: '新品开发进度' });
  for (const [width, height, screenshot] of [[390, 844, 'director-home-phone-390.png'], [320, 780, 'director-home-phone.png']] as const) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: '打开菜单', exact: true }).waitFor();
    await firstItem.waitFor();
    await projects.waitFor();
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
    });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    const [risk, watch, table, first, development] = await Promise.all([
      metrics.getByRole('button', { name: /^交期风险/u }).boundingBox(),
      metrics.getByRole('button', { name: /^需要关注/u }).boundingBox(),
      tracking.boundingBox(), firstItem.boundingBox(), projects.boundingBox(),
    ]);
    const geometry = `视口 ${width}×${height}，位置 ${JSON.stringify({ risk, watch, table, first, development })}`;
    assert.ok(risk && watch && table && first && development, `首页布局区域应显示。${geometry}`);
    assert.ok(risk.y >= 0 && risk.y + risk.height <= table.y && watch.y + watch.height <= table.y,
      `交期风险和需要关注显示在事项跟踪上方。${geometry}`);
    assert.ok(first.y >= table.y && first.y + first.height <= height, `首条事项在手机首屏可见。${geometry}`);
    assert.ok(table.y + table.height <= development.y, `事项跟踪在新品开发之前。${geometry}`);
    await page.screenshot({ path: join(out, screenshot), animations: 'disabled' });
  }
  await page.setViewportSize({ width: 1440, height: 900 });
}

async function seedDevelopment(page: Page, origin: URL, resource: 'projects' | 'nodes', data: object) {
  const response = await page.request.post(new URL('/api/v1/product-development/' + resource, origin).href, { data });
  assert.ok(response.ok(), '合成新品 ' + resource + ' HTTP ' + response.status());
}

async function select(combobox: Locator, page: Page, name: string | RegExp) {
  await combobox.click();
  await page.locator('.ant-select-dropdown:visible .ant-select-item-option')
    .getByText(name, { exact: true }).click();
}

async function fillDate(input: Locator, date: string) {
  await input.fill(date);
  await input.press('Enter');
}

export async function checkOrderLineNote({ page, manager, origin, out }: Scenario & { readonly page: Page; readonly manager: Page }) {
  const progress = new URL(`/lines?store=${store}&drill=stage%3Ano_batch&lens=delivery`, origin);
  await page.goto(progress.href);
  const current = page.getByRole('region', { name: '按店铺交付结果', exact: true });
  const row = current.getByRole('row').filter({ has: page.getByRole('link', { name: finishedName, exact: true }) });
  const detail = row.getByRole('link', { name: '查看订单行详情', exact: true });
  await detail.waitFor();
  const order = new URL(await detail.getAttribute('href') ?? '', origin);
  const lineId = decodeURIComponent(order.pathname.split('/').at(-1) ?? '');
  assert.equal(order.searchParams.get('store'), store);
  const line = await page.request.get(new URL('/api/v1' + order.pathname, origin).href);
  assert.ok(line.ok());
  assert.deepEqual((await line.json()).batches, []);

  const oldNote = '旧的订单行备注';
  const newNote = '合成成品最新备注';
  const followUps = new URL('/api/v1/follow-ups', origin);
  const old = await page.request.post(followUps.href, { data: { orderLineId: lineId, kind: 'note', text: oldNote } });
  assert.ok(old.ok());
  await page.reload();
  await row.getByText(oldNote, { exact: true }).waitFor();
  assert.equal(await current.getByRole('textbox').count(), 0);
  await detail.click();
  await page.waitForURL(order.href);
  const note = page.getByRole('region', { name: '订单行备注', exact: true });
  await note.getByText(oldNote, { exact: true }).waitFor();
  const textbox = note.getByRole('textbox', { name: '订单行备注', exact: true });
  await textbox.fill(newNote);
  assert.deepEqual(await recordOrderFollowUp(page, note.getByRole('button', { name: '保存备注', exact: true })), {
    orderLineId: lineId, kind: 'note', text: newNote,
  });
  await note.getByText(newNote, { exact: true }).waitFor();
  await page.getByRole('link', { name: '返回按店铺交付', exact: true }).click();
  await page.waitForURL(progress.href);
  await row.getByText(newNote, { exact: true }).waitFor();
  await detail.and(page.locator('a:focus')).waitFor();
  assert.equal(await row.getByText(oldNote, { exact: true }).count(), 0);

  await page.setViewportSize({ width: 320, height: 800 });
  const mobileProduct = page.getByRole('link', { name: `${finishedPo} ${finishedName}`, exact: true });
  const mobileRow = current.getByRole('row').filter({ has: mobileProduct });
  await mobileRow.getByRole('button', { name: '展开来源', exact: true }).click();
  await page.waitForURL((url) => url.searchParams.getAll('openLine').includes(lineId));
  const mobileProgress = page.url();
  await current.getByText(newNote, { exact: true }).scrollIntoViewIfNeeded();
  assert.equal(await current.getByRole('textbox').count(), 0);
  await page.screenshot({ path: join(out, 'order-line-note-mobile.png'), animations: 'disabled' });
  const mobileOrder = new URL(await mobileProduct.getAttribute('href') ?? '', origin);
  await mobileProduct.click();
  await page.waitForURL(mobileOrder.href);
  await note.getByText(newNote, { exact: true }).waitFor();
  await textbox.fill('这条草稿属于成品');
  const material = page.getByRole('region', { name: '关联采购事项', exact: true }).locator('a[href^="/lines/"]').first();
  const materialUrl = new URL(await material.getAttribute('href') ?? '', origin);
  assert.ok(materialUrl.pathname.startsWith('/lines/') && materialUrl.pathname !== order.pathname);
  const materialId = decodeURIComponent(materialUrl.pathname.split('/').at(-1) ?? '');
  await material.click();
  await page.waitForURL(materialUrl.href);
  await page.getByText('订单行 ' + materialId, { exact: false }).waitFor();
  await textbox.waitFor();
  assert.equal(await textbox.inputValue(), '', '切换到物料后不应带入成品订单行的草稿');
  await page.getByRole('link', { name: '返回原订单', exact: true }).click();
  await page.waitForURL(mobileOrder.href);
  await material.and(page.locator('a:focus')).waitFor();
  await page.getByRole('link', { name: '返回按店铺交付', exact: true }).click();
  await page.waitForURL(mobileProgress);
  await mobileProduct.and(page.locator('a:focus')).waitFor();
  await page.setViewportSize({ width: 1440, height: 900 });

  const legacyReturn = new URLSearchParams({ view: 'current', store, drill: 'stage:no_batch', openLine: lineId, focusLine: lineId });
  const legacyOrder = new URL(order.pathname, origin);
  legacyOrder.searchParams.set('backToProgress', legacyReturn.toString());
  await page.goto(legacyOrder.href);
  await sidebarNavigation(page).getByRole('link', { name: '按店铺交付', exact: true, current: 'page' }).waitFor();
  const legacyTarget = new URL('/lines', origin);
  legacyReturn.delete('view');
  legacyReturn.set('lens', 'delivery');
  legacyTarget.search = legacyReturn.toString();
  await page.getByRole('navigation', { name: '当前位置' }).getByRole('link', { name: '按店铺交付', exact: true }).click();
  await page.waitForURL(legacyTarget.href);
  await row.getByRole('link', { name: finishedName, exact: true }).and(page.locator('a:focus')).waitFor();
  await current.getByRole('region', { name: '成品与关联采购事项', exact: true }).waitFor();

  await manager.goto(progress.href);
  const managerRow = manager.getByRole('region', { name: '按店铺交付结果', exact: true }).getByRole('row').filter({ hasText: finishedName });
  await managerRow.getByRole('link', { name: finishedName, exact: true }).waitFor();
  assert.equal(await managerRow.getByText(newNote, { exact: true }).count(), 0);
  await managerRow.getByRole('link', { name: finishedName, exact: true }).click();
  await manager.getByText(newNote, { exact: true }).waitFor();
  await manager.getByText(oldNote, { exact: true }).waitFor();
  assert.equal(await manager.getByRole('button', { name: '保存备注', exact: true }).count(), 0);
  const denied = await manager.request.post(followUps.href, { data: { orderLineId: lineId, kind: 'note', text: '管理账号不可写' } });
  assert.equal(denied.status(), 403);

  const batchedLineId = 'hz09-line-250';
  const batchId = 'hz09-batch-250';
  const batchedOrder = new URL(`/lines/${batchedLineId}?focusBatch=${batchId}`, origin);
  await page.goto(batchedOrder.href);
  const promise = '合成批次工厂承诺';
  await page.getByRole('textbox', { name: '工厂承诺', exact: true }).fill(promise);
  assert.deepEqual(await recordOrderFollowUp(page, page.getByRole('button', { name: '记工厂承诺', exact: true })), {
    orderLineId: batchedLineId, batchId, kind: 'promise', text: promise,
  });
  await page.getByText(promise, { exact: true }).waitFor();
  await note.getByText('暂无订单行备注', { exact: true }).waitFor();
  const batchedLineNote = '整笔合成订单等待确认';
  await textbox.fill(batchedLineNote);
  await recordOrderFollowUp(page, note.getByRole('button', { name: '保存备注', exact: true }));
  await note.getByText(batchedLineNote, { exact: true }).waitFor();

  const batchNote = '合成批次等待承运回复';
  await page.goto(new URL(`/today?drawer=batch%3A${batchId}&draft=note`, origin).href);
  const followUp = page.getByRole('dialog', { name: '记录跟进', exact: true });
  await followUp.getByText(/合成待催 250/).first().waitFor();
  await select(followUp.getByRole('combobox', { name: '类型', exact: true }), page, '备注');
  await followUp.getByTitle('备注', { exact: true }).waitFor();
  await followUp.getByLabel('内容', { exact: true }).fill(batchNote);
  assert.deepEqual(await recordOrderFollowUp(page, followUp.getByRole('button', { name: '保存跟进记录', exact: true })), {
    orderLineId: batchedLineId, batchId, kind: 'note', text: batchNote,
  });
  await page.goto(batchedOrder.href);
  await note.getByText(batchedLineNote, { exact: true }).waitFor();
  await page.getByRole('listitem').filter({ hasText: batchNote }).waitFor();
  return { po: finishedPo, initialBatches: 0, oldNote, newNote, mobile: true, restoredFilter: progress.search, isolatedDraft: true, managerWrite: denied.status(), promise, batchedLineNote, batchNote };
}

async function recordOrderFollowUp(page: Page, button: Locator): Promise<unknown> {
  const [saved] = await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/follow-ups' && response.request().method() === 'POST'),
    button.click(),
  ]);
  assert.equal(saved.status(), 200);
  return saved.request().postDataJSON();
}
