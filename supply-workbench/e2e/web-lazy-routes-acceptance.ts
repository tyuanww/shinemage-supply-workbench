import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import type { Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

const origin = new URL(process.argv[2] ?? '');
assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.port && origin.port !== '8080',
  'Use the isolated application on a dedicated loopback port');
const accessCode = process.env.DEV_ACCESS_CODE;
assert.ok(accessCode, 'Set DEV_ACCESS_CODE for the isolated application');
const buyer = '0199f0a0-0000-7000-8000-000000000002';
const requireRenderer = createRequire(new URL('../packages/report-renderers/package.json', import.meta.url));
const { chromium }: typeof import('../node_modules/.pnpm/node_modules/playwright/index.js') = requireRenderer('playwright');

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(12_000);
  await checkDeepLink(page, accessCode);
  await checkSessionDenied(page);
  await checkSessionRecovery(page, 'network');
  await checkSessionRecovery(page, 'server');
  await checkRiskEntry(page);
  await checkPermission(page);
  await checkPendingNavigation(page);
  await checkRouteRecovery(page);
  console.log('Chrome route acceptance passed: keyboard login, session recovery, risk entry, deep-link refresh, detail return and focus, permission, pending navigation, route failure recovery');
} finally {
  await browser.close();
}

async function checkDeepLink(page: Page, code: string) {
  const listUrl = new URL('/lines?q=UI-DEMO-005#order-query', origin).href;
  await page.goto(listUrl);
  await page.waitForURL(new URL('/login', origin).href);
  const user = page.getByLabel('用户', { exact: true });
  const password = page.getByLabel('访问码', { exact: true });
  await user.waitFor();
  await page.keyboard.press('Tab');
  await user.and(page.locator(':focus')).waitFor();
  await user.fill(buyer);
  await page.keyboard.press('Tab');
  await password.and(page.locator(':focus')).waitFor();
  await password.fill(code);
  await page.keyboard.press('Enter');
  await page.waitForURL(listUrl);
  const link = page.getByRole('link', { name: 'UI-DEMO-005', exact: true });
  await link.waitFor();
  await page.reload();
  await link.waitFor();
  assert.equal(page.url(), listUrl);
  await link.press('Enter');
  await page.waitForURL((url) => url.pathname === '/lines/ui-demo-line-buyer');
  await page.getByRole('heading', { name: 'UI-DEMO-005', exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(listUrl);
  await link.and(page.locator(':focus')).waitFor();

  const trigger = page.getByRole('button', { name: '搜索单号、品名、供应商', exact: true });
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: '搜索', exact: true });
  await dialog.getByRole('combobox').and(page.locator(':focus')).waitFor();
  await page.keyboard.press('Escape');
  await trigger.and(page.locator(':focus')).waitFor();
}

async function resourcesOf(page: Page) {
  const names = await page.evaluate(() => window.performance.getEntriesByType('resource').map(({ name }) => name));
  return names.map((name) => new URL(name));
}

async function checkSessionDenied(page: Page) {
  await page.route('**/api/v1/me', (route) => route.fulfill({
    status: 403, json: { error: { code: 'FORBIDDEN', message: '当前角色不能读取这个资源', details: null } },
  }), { times: 1 });
  await page.goto(new URL('/today', origin).href);
  await page.getByLabel('用户', { exact: true }).waitFor();
  assert.equal(page.url(), new URL('/login', origin).href);
}

async function checkSessionRecovery(page: Page, failure: 'network' | 'server') {
  const target = new URL('/today?view=risk&store=all#risk', origin).href;
  await page.route('**/api/v1/me', (route) => failure === 'network' ? route.abort('failed') : route.fulfill({
    status: 503, json: { error: { code: 'INTERNAL', message: '服务暂不可用', details: null } },
  }), { times: 1 });
  await page.goto(target);
  await page.getByText('会话没有读出来', { exact: true }).waitFor();
  const resources = await resourcesOf(page);
  assert.ok(!resources.some(({ pathname }) => pathname.startsWith('/assets/workbench-')), 'Session failure loaded the workbench');
  await page.getByRole('button', { name: '重试', exact: true }).press('Enter');
  await page.getByRole('region', { name: '交期风险待处理' }).waitFor();
  assert.equal(page.url(), target);
  await page.goto('about:blank');
}

async function checkRiskEntry(page: Page) {
  const target = new URL('/today?view=risk&store=all#risk', origin).href;
  await page.goto(target);
  const risk = page.getByRole('region', { name: '交期风险待处理' });
  await risk.getByRole('status').filter({ hasText: '批交期风险' }).waitFor();
  assert.equal(page.url(), target);
  const resources = await resourcesOf(page);
  assert.ok(!resources.some(({ pathname }) => pathname.startsWith('/assets/TodayPage-') ||
    pathname === '/api/v1/plan/daily' || pathname === '/api/v1/today'),
    'Risk deep links must not load the daily workspace');
  await risk.getByRole('link', { name: '查看今日事项' }).press('Enter');
  await page.locator('.today-action-rows[aria-busy=false]:not([inert])').first().waitFor();
  await page.goBack();
  await page.waitForURL(target);
  await risk.waitFor();
}

async function checkPermission(page: Page) {
  const requested: string[] = [];
  const onRequest = (request: { url(): string }) => requested.push(new URL(request.url()).pathname);
  page.on('request', onRequest);
  try {
    await page.goto(new URL('/settings?section=settings#audit', origin).href);
    await page.getByRole('heading', { name: '这个角色看不到这页。' }).waitFor();
    assert.equal(requested.some((path) => path.startsWith('/assets/SettingsPage-') || path === '/api/v1/settings'), false);
  } finally {
    page.off('request', onRequest);
  }
  const denied = await page.request.get(new URL('/api/v1/settings/data-sources', origin).href);
  assert.equal(denied.status(), 403);
}

async function checkPendingNavigation(page: Page) {
  const chunk = '**/assets/ProductPages-*.js';
  let release: () => void = () => {};
  const pause = new Promise<void>((resolve) => { release = resolve; });
  await page.route(chunk, async (route) => {
    await pause;
    await route.continue();
  }, { times: 1 });
  try {
    await page.goto(new URL('/products?view=table', origin).href, { waitUntil: 'commit' });
    await page.getByRole('status', { name: '正在加载页面' }).and(page.locator('main *')).waitFor();
    await page.getByRole('link', { name: 'SHINE MAGE Supply', exact: true }).press('Enter');
    await page.waitForURL(new URL('/today', origin).href);
    await page.locator('.today-action-rows[aria-busy=false]:not([inert])').first().waitFor();
  } finally {
    release();
  }
  await page.waitForLoadState('networkidle');
  assert.equal(new URL(page.url()).pathname, '/today');
  assert.equal(await page.locator('main a[href="/products/ui-demo-cleanser"]').count(), 0);
}

async function checkRouteRecovery(page: Page) {
  const target = new URL('/products?view=table&q=演示净润#catalog', origin).href;
  const chunk = '**/assets/ProductPages-*.js';
  const failedChunks = new Set<string>();
  let release: () => void = () => {};
  const pause = new Promise<void>((resolve) => { release = resolve; });
  await page.route(chunk, async (route) => {
    failedChunks.add(route.request().url());
    await pause;
    await route.abort('failed');
  });
  try {
    await page.goto(target, { waitUntil: 'commit' });
    await page.getByRole('navigation', { name: '主导航' }).waitFor();
    await page.getByRole('status', { name: '正在加载页面' }).waitFor();
    await page.getByRole('navigation', { name: '当前位置' }).getByText('档案列表', { exact: true }).waitFor();
  } finally {
    release();
  }
  const alert = page.getByRole('alert').filter({ hasText: '页面没有加载完成' });
  await alert.waitFor();
  assert.equal(failedChunks.size, 1);
  await page.unroute(chunk);
  assert.equal(page.url(), target);
  const reload = alert.getByRole('button', { name: '重新加载', exact: true });
  await reload.press('Enter');
  await page.locator('main a[href="/products/ui-demo-cleanser"]').first().waitFor();
  assert.equal(page.url(), target);
}
