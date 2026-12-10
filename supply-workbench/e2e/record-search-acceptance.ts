import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

export async function checkRecordSearch(page: Page, origin: URL, out: string) {
  const trigger = page.getByRole('button', { name: '搜索单号、品名、供应商', exact: true });
  const dialog = page.getByRole('dialog', { name: '搜索', exact: true });
  const input = dialog.getByRole('combobox');
  const product = dialog.locator('a[href="/products/ui-demo-cream"]');
  const party = dialog.locator('a[href="/parties/ui-demo-factory"]');
  const layouts = [];
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(new URL('/lines', origin).href);
    await trigger.click();
    await dialog.getByText('输入至少 2 个字符开始搜索').waitFor();
    await input.fill('不存在的合成记录');
    await dialog.getByText('没有找到匹配记录').waitFor();
    await input.press('Enter');
    await input.and(page.locator(':focus')).waitFor();
    await input.fill('2099000000200');
    await product.waitFor();
    await page.evaluate(async () => { await document.fonts.ready; });
    await page.screenshot({ path: join(out, 'record-search-' + width + '.png'), animations: 'disabled' });
    const box = await dialog.boundingBox();
    const inputBox = await dialog.locator('.sw-command-input-group').boundingBox();
    const rowBox = await product.boundingBox();
    const keysBox = await dialog.locator('footer').boundingBox();
    assert.ok(box && inputBox && rowBox);
    assert.equal(box.width, width === 1440 ? 448 : width - 32);
    assert.equal(box.x, (width - box.width) / 2);
    assert.ok(Math.abs(box.y - 800 / 3) < 1);
    assert.equal(inputBox.height, 32);
    assert.equal(rowBox.height, 48);
    assert.equal(keysBox?.height ?? 0, width === 1440 ? 37 : 0);
    layouts.push({ width, dialog: box, inputHeight: inputBox.height, rowHeight: rowBox.height, keysHeight: keysBox?.height ?? 0 });
    if (width === 1440) {
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.locator('html[data-color-mode="dark"]').waitFor();
      await page.screenshot({ path: join(out, 'record-search-1440-dark.png'), animations: 'disabled' });
      await page.emulateMedia({ colorScheme: null });
      await product.click();
    } else {
      await input.press('Home');
      await input.press('End');
      await product.and(page.locator('[aria-selected="true"]')).waitFor();
      await input.press('Enter');
    }
    await page.waitForURL(new URL('/products/ui-demo-cream', origin).href);
    await trigger.click();
    await input.fill('合成包材简称');
    await party.getByText(/别名 合成包材简称/u).waitFor();
    await input.press('Enter');
    await page.waitForURL(new URL('/parties/ui-demo-factory', origin).href);
    await trigger.click();
    await input.fill('合成包材简称');
    await dialog.getByRole('option', { name: '演示包装工厂 · 供应商订单' }).click();
    await page.waitForURL((url) => url.pathname === '/lines' && url.searchParams.get('supplierPartyId') === 'ui-demo-factory');
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  return { barcodeDetail: '/products/ui-demo-cream', matchedAlias: '合成包材简称', supplierOrders: 'ui-demo-factory', layouts };
}
