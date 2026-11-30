import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { Locator, Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

const requireImporters = createRequire(new URL('../packages/importers/package.json', import.meta.url));
const xlsx: typeof import('../node_modules/.pnpm/node_modules/xlsx/types/index.js') = requireImporters('xlsx');
const catalog = '/products';
const createPath = '/products/new';

export async function checkProductCreation({ page, buyer, manager, origin, out }: {
  readonly page: Page; readonly buyer: Page; readonly manager: Page; readonly origin: URL; readonly out: string;
}) {
  await checkCreationAccess({ buyer, manager, origin });
  const product = await checkManualCreation({ page, origin, out });
  const excel = await checkExcelCreation({ page, origin });
  await checkExcelEdit({ page, origin, product });
  return { manual: product, slots: ['外包装', '内包装'], excel, excelUpdate: product };
}

async function checkCreationAccess({ buyer, manager, origin }: {
  readonly buyer: Page; readonly manager: Page; readonly origin: URL;
}) {
  await manager.goto(new URL(catalog, origin).href);
  await manager.getByRole('heading', { name: '产品档案', exact: true, level: 1 }).waitFor();
  assert.equal(await manager.getByRole('link', { name: '新建产品', exact: true }).count(), 0);
  assert.equal(await manager.getByRole('button', { name: 'Excel 批量导入', exact: true }).count(), 0);
  await buyer.goto(new URL(catalog, origin).href);
  await buyer.getByRole('button', { name: 'Excel 批量导入', exact: true }).waitFor();
  assert.equal(await buyer.getByRole('link', { name: '新建产品', exact: true }).count(), 0);
  await buyer.goto(new URL(createPath, origin).href);
  await buyer.getByRole('heading', { name: '这个角色看不到这页。', exact: true }).waitFor();
}

async function checkManualCreation({ page, origin, out }: { readonly page: Page; readonly origin: URL; readonly out: string }) {
  const sku = '合成验收双包装商品';
  const source = new URL('/products?q=2099000000101', origin);
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto(source.href);
  await page.getByRole('link', { name: '新建产品', exact: true }).click();
  const breadcrumb = page.getByRole('navigation', { name: '当前位置' });
  await breadcrumb.getByRole('link', { name: '产品档案', exact: true }).click();
  await page.waitForURL(source.href);
  await page.getByRole('link', { name: '新建产品', exact: true }).click();
  const skuField = page.getByRole('textbox', { name: 'SKU 名称', exact: true });
  const submit = page.getByRole('button', { name: '保存产品', exact: true });
  await submit.click();
  assert.ok(await skuField.evaluate(node => node === document.activeElement));
  await skuField.fill(sku);
  await page.getByRole('textbox', { name: '完整条码', exact: true }).fill('0299900000123-2');
  await page.getByRole('textbox', { name: '净含量', exact: true }).fill('50 mL');
  await setPackaging(page, '外包装图片', 'outer.png');
  await setPackaging(page, '内包装图片', 'inner.png');
  const widthGap = await page.locator('.product-create').evaluate(section =>
    (section.parentElement?.getBoundingClientRect().width ?? 0) - section.getBoundingClientRect().width);
  assert.ok(Math.abs(widthGap) < 2, 'The create page should fill the available workspace on wide desktops');
  await page.screenshot({ path: join(out, 'product-create-desktop.png'), animations: 'disabled' });
  await page.setViewportSize({ width: 390, height: 900 });
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
  await page.screenshot({ path: join(out, 'product-create-phone.png'), animations: 'disabled', fullPage: true });
  await submit.click();
  await page.waitForURL(url => /^\/products\/(?!new$)[^/]+$/u.test(url.pathname));
  await page.getByRole('heading', { name: sku, exact: true, level: 1 }).waitFor();
  await checkDualGallery({ page, sku, out });
  const detail = new URL(page.url()).pathname;
  await page.getByRole('link', { name: '返回产品档案', exact: true }).click();
  await page.waitForURL(source.href);
  return detail;
}

async function setPackaging(page: Page, label: string, name: string) {
  const sample = await page.evaluate(({ fileName, title }) => {
    const canvas = document.createElement('canvas');
    canvas.width = 420;
    canvas.height = 400;
    const painter = canvas.getContext('2d');
    if (painter === null) throw new Error('缺少测试图片的画布');
    painter.fillStyle = fileName === 'outer.png' ? '#EEE6F7' : '#E3EDF0';
    painter.fillRect(0, 0, 420, 400);
    painter.fillStyle = fileName === 'outer.png' ? '#72558A' : '#496873';
    painter.fillRect(136, 72, 148, 234);
    painter.font = '20px sans-serif';
    painter.textAlign = 'center';
    painter.fillText(title, 210, 352);
    return canvas.toDataURL('image/png').split(',')[1];
  }, { fileName: name, title: label });
  assert.ok(sample);
  await page.getByLabel(label, { exact: true }).setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.from(sample, 'base64') });
  const preview = page.getByRole('img', { name: `${label}预览`, exact: true });
  await preview.waitFor();
  await assertImageLoaded(preview);
}

async function checkDualGallery({ page, sku, out }: { readonly page: Page; readonly sku: string; readonly out: string }) {
  const gallery = page.getByRole('region', { name: '包装图片', exact: true });
  const outer = gallery.getByRole('button', { name: '外包装', exact: true });
  const inner = gallery.getByRole('button', { name: '内包装', exact: true });
  assert.equal(await outer.getAttribute('aria-pressed'), 'true');
  const outerImage = gallery.getByAltText(`${sku} · 外包装`, { exact: true });
  await assertImageLoaded(outerImage);
  const outerSrc = await outerImage.getAttribute('src');
  await inner.press('Enter');
  assert.equal(await inner.getAttribute('aria-pressed'), 'true');
  const innerImage = gallery.getByAltText(`${sku} · 内包装`, { exact: true });
  await assertImageLoaded(innerImage);
  assert.notEqual(await innerImage.getAttribute('src'), outerSrc);
  await page.reload();
  await assertImageLoaded(outerImage);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.screenshot({ path: join(out, 'product-archive-dual-packaging.png'), animations: 'disabled' });
}

async function assertImageLoaded(image: Locator) {
  await image.waitFor();
  assert.ok(await image.evaluate(async (node) => {
    if (!(node instanceof window.HTMLImageElement)) return false;
    await node.decode();
    return node.naturalWidth > 0;
  }));
}

async function checkExcelCreation({ page, origin }: { readonly page: Page; readonly origin: URL }) {
  const sku = '合成验收 Excel 新建';
  const barcode = '0299900000456';
  await page.goto(new URL(createPath, origin).href);
  await page.getByRole('button', { name: '通过 Excel 新建', exact: true }).click();
  await importWorkbook({ page, sku, barcode, confirm: '确认新增 1 款' });
  await page.getByRole('link', { name: `查看产品档案 ${barcode}`, exact: true }).click();
  await page.getByRole('heading', { name: sku, exact: true, level: 1 }).waitFor();
  return new URL(page.url()).pathname;
}

async function checkExcelEdit({ page, origin, product }: { readonly page: Page; readonly origin: URL; readonly product: string }) {
  const sku = '合成验收 Excel 更新';
  await page.goto(new URL(`${product}?card=history`, origin).href);
  const history = page.getByRole('tabpanel', { name: '版本历史', exact: true });
  await history.getByRole('heading', { name: '第 1 版 · 手工维护', exact: true }).waitFor();
  await page.getByRole('button', { name: '更新此产品', exact: true }).click();
  await importWorkbook({ page, sku, barcode: '0299900000123-2', confirm: '确认更新此产品' });
  await page.getByRole('button', { name: '关闭', exact: true }).click();
  await history.getByRole('heading', { name: '第 2 版 · Excel 更新', exact: true }).waitFor();
  await page.getByRole('heading', { name: sku, exact: true, level: 1 }).waitFor();
  await page.getByRole('tab', { name: '档案总览', exact: true }).click();
  const gallery = page.getByRole('region', { name: '包装图片', exact: true });
  await assertImageLoaded(gallery.getByAltText(`${sku} · 外包装`, { exact: true }));
}

async function importWorkbook({ page, sku, barcode, confirm }: {
  readonly page: Page; readonly sku: string; readonly barcode: string; readonly confirm: string;
}) {
  const dialog = page.getByRole('dialog');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    dialog.getByRole('button', { name: '下载 Excel 模板', exact: true }).click(),
  ]);
  const template = xlsx.readFile(await download.path());
  const sheet = template.Sheets['产品档案'];
  assert.ok(sheet);
  const [headers] = xlsx.utils.sheet_to_json<string[]>(sheet, { header: 1 });
  assert.ok(headers?.includes('产品条码') && headers.includes('SKU名称'));
  const values = new Map([['产品条码', barcode], ['SKU名称', sku]]);
  xlsx.utils.sheet_add_aoa(sheet, [headers.map(header => values.get(header) ?? null)], { origin: 'A2' });
  const buffer: Buffer = xlsx.write(template, { type: 'buffer', bookType: 'xlsx' });
  const picker = dialog.getByRole('button', { name: /^选择或拖入 Excel 文件/u });
  await picker.locator('input[type="file"]').setInputFiles({
    name: '合成产品档案.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer,
  });
  await dialog.getByRole('button', { name: '生成预览', exact: true }).click();
  await dialog.getByRole('heading', { name: '核对导入预览', exact: true }).waitFor();
  await dialog.getByRole('button', { name: confirm, exact: true }).click();
  await dialog.getByRole('heading', { name: '导入回执', exact: true }).waitFor();
}
