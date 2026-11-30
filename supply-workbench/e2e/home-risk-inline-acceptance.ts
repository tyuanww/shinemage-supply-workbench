import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Locator, Page, Route } from '../node_modules/.pnpm/node_modules/playwright/index.js';
import { writeAcceptanceJson } from './acceptance-diagnostics.ts';
import { seedDemoFixture } from './procurement-today-acceptance.ts';

const legacyOverdue = '/home?signal=overdue';
const fixtureId = 'home-overdue-layout:';
const overdue = fixtureId + '2';
const late = fixtureId + '1';

export async function checkHomeRiskInline({ desktop, mobile, origin, out }: {
  readonly desktop: Page;
  readonly mobile: Page;
  readonly origin: URL;
  readonly out: string;
}) {
  seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout.sql', import.meta.url));
  try {
    seedDemoFixture(new URL('../fixtures/demo/home-risk-inline-dates.sql', import.meta.url));
    await desktop.setViewportSize({ width: 1440, height: 900 });
    await checkFirstScreenByHoldingBrandRead(desktop, origin);
    const checks = [
      await checkAtWidth(desktop, origin, out, { width: 1440, touch: false }),
      await checkAtWidth(mobile, origin, out, { width: 390, touch: true }),
    ];
    const widePhoneRiskDates = await checkWidePhoneRiskDates(mobile, origin);
    await checkStoreScope(desktop, origin);
    const result = { checks, firstScreenTogether: true, legacyOverdue, legacyDrawer: true, storeScope: true, widePhoneRiskDates };
    await writeAcceptanceJson(join(out, 'home-risk-inline.json'), result);
    return result;
  } finally {
    seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout-cleanup.sql', import.meta.url));
  }
}

async function checkFirstScreenByHoldingBrandRead(page: Page, origin: URL) {
  const brands = new URL('/api/v1/dashboard/director/brands', origin).href;
  const gate = Promise.withResolvers<void>();
  const hold = async (route: Route) => { await gate.promise; await route.continue(); };
  await page.route(brands, hold);
  try {
    const lines = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/lines' && response.ok());
    const schedule = page.waitForResponse((response) => new URL(response.url()).pathname === '/api/v1/dashboard/director/schedule' && response.ok());
    await page.goto(new URL('/home', origin).href);
    await Promise.all([lines, schedule]);
    const preparing = page.getByRole('status').and(page.getByText('正在加载首页数据', { exact: true }));
    await preparing.waitFor();
    await page.locator('.director-metrics[data-pending="true"]').waitFor();
    assert.equal(await page.getByRole('group', { name: '事项概览' }).count(), 0);
    assert.equal(await page.getByRole('region', { name: '事项跟踪明细' }).count(), 0);
    assert.equal(await page.getByRole('region', { name: '新品开发进度' }).count(), 0);
    gate.resolve();
    await preparing.waitFor({ state: 'hidden' });
    await page.getByRole('group', { name: '事项概览' }).getByRole('button', { name: /^交期风险/u }).waitFor();
    await page.getByRole('region', { name: '事项跟踪明细' }).getByRole('table').waitFor();
    await page.getByRole('region', { name: '新品开发进度' }).waitFor();
  } finally {
    gate.resolve();
    await page.unroute(brands, hold);
  }
}

async function checkAtWidth(page: Page, origin: URL, out: string, { width, touch }: { width: number; touch: boolean }) {
  assert.equal(page.viewportSize()?.width, width);
  await page.goto(new URL(legacyOverdue, origin).href);
  const register = page.getByRole('region', { name: '事项跟踪明细', exact: true });
  const metric = page.getByRole('group', { name: '事项概览' }).getByRole('button', { name: /^交期风险/u });
  const drawer = page.getByRole('dialog', { name: '交期风险', exact: true });
  const group = register.getByRole('link', { name: '查看这组订单', exact: true });
  await register.getByText('已逾期', { exact: true }).first().waitFor();
  assert.equal(await register.locator(`tr[data-row-key="${late}"]`).count(), 0, '旧逾期链接应排除只晚于需求的订单');
  if (width === 1440) await page.screenshot({ path: join(out, 'home-risk-before-action.png'), animations: 'disabled' });

  await activate(metric, touch);
  await page.waitForURL((url) => url.pathname === '/home'
    && (url.searchParams.get('view') === 'risk' || url.searchParams.get('drawer') === 'risk'));
  const opened = new URL(page.url());
  if (opened.searchParams.has('drawer')) {
    await drawer.waitFor();
    await page.screenshot({ path: join(out, 'home-risk-legacy-drawer.png'), animations: 'disabled' });
  }
  assert.equal(opened.searchParams.get('drawer'), null, '启动交期风险应筛选同页明细，不能打开交期风险抽屉');
  assert.equal(opened.searchParams.get('view'), 'risk');
  assert.equal(opened.searchParams.has('signal'), false, '切到交期风险应显示两类风险');
  await metric.and(page.getByRole('button', { pressed: true })).waitFor();
  await register.getByRole('heading', { name: '事项跟踪明细' }).and(page.locator(':focus')).waitFor();
  await register.getByText('已逾期', { exact: true }).first().waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  if (touch) {
    const firstBatch = register.getByRole('link', { name: /^查看下一要货批次/u }).first();
    assert.ok(await firstBatch.evaluate((link) => {
      const rect = link.getBoundingClientRect();
      return rect.top >= 0 && rect.bottom <= window.innerHeight && rect.left >= 0 && rect.right <= window.innerWidth;
    }), '手机打开交期风险后，首条可直达批次应完整出现在视口里');
  }
  await page.screenshot({ path: join(out, `home-risk-inline-${width}.png`), animations: 'disabled' });

  const fullGroup = new URL(await group.getAttribute('href') ?? '', origin);
  const ids = fullGroup.searchParams.getAll('riskLine').filter((id) => id.startsWith(fixtureId));
  assert.equal(new Set(ids).size, 18, '查看整组应包含其他分页里的合成风险订单');
  assert.equal(ids.length, 18, '同时命中两类风险也只算一条订单行');

  await selectReason(page, 'late', '确认到货晚于需求', touch);
  const lateRow = register.locator(`tr[data-row-key="${late}"]`);
  await lateRow.getByText('确认到货晚于需求', { exact: true }).waitFor();
  assert.equal(await lateRow.getByText('已逾期', { exact: true }).count(), 0);
  await lateRow.getByText('确认到货日', { exact: true }).waitFor();
  await lateRow.getByText('对应需求日', { exact: true }).waitFor();
  const [confirmed, required] = await lateRow.locator('dd').allTextContents();
  assert.ok(confirmed && required, '风险行应列出两个日期');
  assert.match(confirmed, /^\d{4}-\d{2}-\d{2}$/u);
  assert.match(required, /^\d{4}-\d{2}-\d{2}$/u);
  assert.ok(confirmed > required);
  const lateState = page.url();
  assert.equal(new URL(lateState).searchParams.get('view'), 'risk');
  assert.deepEqual(new URL(await group.getAttribute('href') ?? '', origin).searchParams.getAll('riskLine')
    .filter((id) => id.startsWith(fixtureId)).sort(), [late, fixtureId + '3'], '整组应遵循当前原因筛选');
  const batch = lateRow.getByRole('link', { name: /^查看下一要货批次/u });
  await checkDateLayout(lateRow, batch, touch);
  if (!touch) await checkDesktopCardHeads(page);
  await lateRow.screenshot({ path: join(out, `home-risk-late-row-${width}.png`), animations: 'disabled' });
  await activate(batch, touch);
  await page.waitForURL((url) => decodeURIComponent(url.pathname) === '/lines/' + late
    && url.searchParams.get('focusBatch') === late + ':batch');
  const selectedBatch = page.getByRole('region', { name: '批次', exact: true }).locator('li[tabindex="-1"]:focus');
  await selectedBatch.getByRole('heading', { name: '第 1 批', exact: true }).waitFor();
  await selectedBatch.getByText(confirmed, { exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(lateState);
  await batch.and(page.locator(':focus')).waitFor();

  await activate(group, touch);
  const results = page.getByRole('region', { name: '首页交期风险结果', exact: true });
  await results.locator(`tr[data-row-key="${late}"]`).getByText('确认到货晚于需求', { exact: true }).waitFor();
  assert.equal(await results.locator(`tr[data-row-key="${overdue}"]`).count(), 0);
  await activate(page.getByRole('link', { name: '返回首页', exact: true }), touch);
  await page.waitForURL(lateState);
  await group.and(page.locator(':focus')).waitFor();

  await selectReason(page, 'overdue', '已逾期', touch);
  await register.locator(`tr[data-row-key="${overdue}"]`).getByText('已逾期', { exact: true }).waitFor();
  assert.equal(await lateRow.count(), 0);
  const legacyDrawer = new URL('/home?signal=overdue&drawer=risk', origin);
  await page.goto(legacyDrawer.href);
  await drawer.getByRole('link', { name: '查看这组订单', exact: true }).waitFor();
  if (touch) await drawer.getByRole('button', { name: '关闭交期风险', exact: true }).tap();
  else await page.keyboard.press('Escape');
  await drawer.waitFor({ state: 'hidden' });
  await metric.and(page.locator(':focus')).waitFor();
  await page.waitForURL(new URL(legacyOverdue, origin).href);
  return { width, input: touch ? 'touch' : 'keyboard', risks: ['已逾期', '确认到货晚于需求'], fixtureOrders: ids.length, batchReturnFocus: true, groupReturnFocus: true };
}

async function checkWidePhoneRiskDates(page: Page, origin: URL) {
  const width = 700;
  const previous = page.viewportSize();
  assert.ok(previous);
  await page.setViewportSize({ ...previous, width });
  try {
    await page.goto(new URL('/home?view=risk&signal=late', origin).href);
    const register = page.getByRole('region', { name: '事项跟踪明细', exact: true });
    const row = register.locator(`tr[data-row-key="${late}"]`);
    const batch = row.getByRole('link', { name: /^查看下一要货批次/u });
    await batch.waitFor();
    await checkDateLayout(row, batch, true);
    return { width, stacked: true };
  } finally {
    await page.setViewportSize(previous);
  }
}

async function checkDateLayout(row: Locator, batch: Locator, touch: boolean) {
  const dates = row.locator('dd');
  const [confirmed, required, action, line] = await Promise.all([
    dates.nth(0).boundingBox(), dates.nth(1).boundingBox(), batch.boundingBox(), row.boundingBox(),
  ]);
  assert.ok(confirmed && required && action && line);
  const evidence = JSON.stringify({ confirmed, required, action, line });
  if (touch) assert.ok(required.y >= confirmed.y + confirmed.height, '手机逐项显示两个日期。' + evidence);
  else assert.ok(Math.abs(confirmed.y - required.y) <= 1 && confirmed.x < required.x, '桌面应在同一行比较两个日期。' + evidence);
  assert.ok(action.y >= required.y + required.height && action.x + action.width <= line.x + line.width + 1,
    '批次入口位于日期下方且完整留在行内');
}

async function checkDesktopCardHeads(page: Page) {
  const tracking = page.getByRole('region', { name: '事项跟踪明细', exact: true });
  const projects = page.getByRole('region', { name: '新品开发进度', exact: true });
  const [workTitle, projectTitle, workHead, projectHead] = await Promise.all([
    tracking.getByRole('heading').boundingBox(), projects.getByRole('heading').boundingBox(),
    tracking.locator('.ant-card-head').boundingBox(), projects.locator('.ant-card-head').boundingBox(),
  ]);
  const evidence = JSON.stringify({ workTitle, projectTitle, workHead, projectHead });
  assert.ok(workTitle && projectTitle && workHead && projectHead);
  assert.ok(Math.abs(workTitle.y - projectTitle.y) <= 1, '桌面卡片标题同一基线。' + evidence);
  assert.ok(Math.abs(workHead.y + workHead.height - projectHead.y - projectHead.height) <= 1, '桌面卡片头部底边对齐。' + evidence);
}

function activate(control: Locator, touch: boolean) {
  return touch ? control.tap() : control.press('Enter');
}

async function selectReason(page: Page, signal: string, reason: string, touch: boolean) {
  const select = page.getByRole('combobox', { name: '筛选关注原因', exact: true });
  const option = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)').getByText(reason, { exact: true });
  if (touch) {
    await select.tap();
    await option.tap();
  } else {
    await select.click();
    await option.click();
  }
  await page.waitForURL((url) => url.searchParams.get('signal') === signal);
}

async function checkStoreScope(page: Page, origin: URL) {
  const register = page.getByRole('region', { name: '事项跟踪明细', exact: true });
  await page.goto(new URL('/home?store=dafuyan&view=risk&q=SYN-HOME-', origin).href);
  await register.getByText(/^当前店铺暂无已确认归属的进行中事项/u).waitFor();
  assert.equal(await register.getByRole('link', { name: '查看这组订单', exact: true }).count(), 0);
  const unassigned = page.getByRole('radio', { name: '未分店铺', exact: true });
  await unassigned.click();
  await page.waitForURL((url) => url.searchParams.get('store') === 'unassigned'
    && url.searchParams.get('view') === 'risk' && url.searchParams.get('q') === 'SYN-HOME-');
  await unassigned.and(page.locator(':checked')).waitFor();
  await register.locator(`tr[data-row-key="${overdue}"]`).getByText('已逾期', { exact: true }).waitFor();
  assert.equal(await register.getByRole('link', { name: '查看这组订单', exact: true }).count(), 0);
  assert.equal(await register.getByRole('link', { name: /^查看下一要货批次/u }).count(), 0);
}
