import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const originValue = process.env.SW_REHEARSAL_ORIGIN;
assert.ok(originValue, 'Missing rehearsal origin');
const origin = new URL(originValue);
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.ok(origin.port && origin.port !== '8080', 'Use the isolated rehearsal port');
const accessCode = process.env.SW_REHEARSAL_LOGIN_CODE;
assert.ok(accessCode, 'Missing synthetic login code');

const requireWeb = createRequire(new URL('../packages/report-renderers/package.json', import.meta.url));
const { chromium }: typeof import('../node_modules/.pnpm/node_modules/playwright/index.js') = requireWeb('playwright');
const browser = await chromium.launch({ channel: process.env.SW_REHEARSAL_BROWSER ?? 'chrome' });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto(new URL('/today', origin).href);
  await page.getByRole('button', { name: '登录', exact: true }).waitFor();
  await page.getByLabel('用户', { exact: true }).fill('0199f0a0-0000-7000-8000-000000000002');
  await page.getByLabel('访问码', { exact: true }).fill(accessCode);
  const login = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/auth/dev/login' && response.request().method() === 'POST');
  await page.getByRole('button', { name: '登录', exact: true }).click();
  assert.equal((await login).status(), 200);

  await page.getByRole('main').getByRole('link', { name: '交期风险', exact: true }).click();
  await page.waitForURL(new URL('/today?view=risk', origin).href);
  const risk = page.getByRole('region', { name: '交期风险待处理', exact: true });
  const order = 'SYN-RISK-OVERDUE';
  const batch = 'inbox-risk-overdue:1';
  await risk.getByRole('row').filter({ hasText: order }).getByRole('link', { name: /第 1 批/u }).click();
  await page.waitForURL((url) => url.pathname === '/lines/inbox-risk-overdue' && url.searchParams.get('focusBatch') === batch);
  await page.getByRole('region', { name: '批次' }).getByRole('heading', { name: '第 1 批', exact: true }).waitFor();
  console.log(JSON.stringify({ role: 'buyer', order, batch, path: new URL(page.url()).pathname, browser: browser.version() }));
} finally {
  await browser.close();
}
