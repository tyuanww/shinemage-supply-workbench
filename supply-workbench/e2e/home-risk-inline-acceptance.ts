import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Locator, Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';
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
    const checks = [
      await checkAtWidth(desktop, origin, out, { width: 1440, touch: false }),
      await checkAtWidth(mobile, origin, out, { width: 390, touch: true }),
    ];
    await checkStoreScope(desktop, origin);
    const result = { checks, legacyOverdue, legacyDrawer: true, storeScope: true };
    await writeAcceptanceJson(join(out, 'home-risk-inline.json'), result);
    return result;
  } finally {
    seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout-cleanup.sql', import.meta.url));
  }
}

async function checkAtWidth(page: Page, origin: URL, out: string, { width, touch }: { width: number; touch: boolean }) {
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
  await register.getByText('当前条件没有匹配事项', { exact: true }).waitFor();
  assert.equal(await register.getByRole('link', { name: '查看这组订单', exact: true }).count(), 0);
  await page.goto(new URL('/home?store=unassigned&view=risk&q=SYN-HOME-', origin).href);
  await register.locator(`tr[data-row-key="${overdue}"]`).getByText('已逾期', { exact: true }).waitFor();
  assert.equal(await register.getByRole('link', { name: '查看这组订单', exact: true }).count(), 0);
  assert.equal(await register.getByRole('link', { name: /^查看下一要货批次/u }).count(), 0);
}
