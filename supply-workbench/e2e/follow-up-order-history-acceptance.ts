import assert from 'node:assert/strict';
import type { Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

type OrderSource = { readonly page: Page; readonly po: string; readonly orderPath: string };

export async function checkOrderQueryHistory({ page, po, orderPath, batchId }: OrderSource & { readonly batchId: string }) {
  const listAddress = page.url();
  const order = page.getByRole('link', { name: po, exact: true });
  await order.press('Enter');
  await page.waitForURL((url) => url.pathname === orderPath);
  await page.goBack();
  await page.waitForURL(listAddress);
  await order.and(page.locator(':focus')).waitFor();

  await page.goForward();
  await page.waitForURL((url) => url.pathname === orderPath);
  await page.reload();
  await page.getByRole('heading', { name: po, exact: true }).waitFor();
  await page.goBack();
  await page.waitForURL(listAddress);
  await order.and(page.locator(':focus')).waitFor();

  const preview = page.getByRole('row').filter({ has: order }).getByRole('button', { name: '预览', exact: true });
  await preview.press('Enter');
  const dialog = page.getByRole('dialog', { name: `${po} 预览`, exact: true });
  const batch = dialog.getByRole('link', { name: '查看第 2 批', exact: true });
  await batch.waitFor();
  const previewAddress = page.url();
  await batch.press('Enter');
  const orderRoute = decodeURIComponent(orderPath);
  await page.waitForURL((url) => decodeURIComponent(url.pathname) === orderRoute && url.searchParams.get('focusBatch') === batchId);
  await page.goBack();
  await page.waitForURL(previewAddress);
  await batch.waitFor();
  await page.waitForFunction(() => document.activeElement?.closest('[role="dialog"]') !== null && document.activeElement !== document.body);
  await page.keyboard.press('Escape');
  await page.waitForURL(listAddress);
  await dialog.waitFor({ state: 'hidden' });
  await preview.and(page.locator(':focus')).waitFor();
}

export async function checkMissingOrderReturn({ page, po, orderPath }: OrderSource) {
  const listAddress = page.url();
  const query = new URL(listAddress).searchParams.get('q');
  const order = page.getByRole('link', { name: po, exact: true });
  await order.press('Enter');
  await page.waitForURL((url) => url.pathname === orderPath);
  await page.getByRole('heading', { name: po, exact: true }).waitFor();

  const listing = (url: URL) => url.pathname === '/api/v1/lines' && url.searchParams.get('q') === query;
  await page.route(listing, async (route) => {
    const response = await route.fetch();
    assert.ok(response.ok());
    const original: { readonly page: { readonly page: number; readonly pageSize: number } } = await response.json();
    await route.fulfill({ response, json: { items: [], page: { ...original.page, total: 0 } } });
  });
  try {
    await page.getByRole('link', { name: '返回跟进中心', exact: true }).press('Enter');
    await page.waitForURL(listAddress);
    const region = page.getByRole('region', { name: '订单查询结果' });
    await region.getByText(/原订单行已不在当前筛选结果/u).waitFor();
    await region.and(page.locator(':focus')).waitFor();
    assert.equal(await order.count(), 0);
  } finally {
    await page.unroute(listing);
  }
}
