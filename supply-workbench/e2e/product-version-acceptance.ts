import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page, Request } from '../node_modules/.pnpm/node_modules/playwright/index.js';

type Version = { readonly version: number; readonly source: string; readonly restoredFrom: number | null };

export async function checkProductVersionHistory({ page, buyer, origin, out, detailPath }: {
  readonly page: Page; readonly buyer: Page; readonly origin: URL; readonly out: string; readonly detailPath: string;
}) {
  const api = new URL('/api/v1' + detailPath + '/versions', origin);
  const history = new URL(detailPath + '?card=history', origin);
  const expectedName = '合成验收双包装商品';
  const snapshotReads = new Map<number, number>();
  const recordSnapshot = (request: Request) => {
    const url = request.url();
    if (request.method() !== 'GET' || !url.startsWith(api.href + '/')) return;
    const version = url.slice(api.href.length + 1);
    if (!/^\d+$/u.test(version)) return;
    const number = Number(version);
    snapshotReads.set(number, (snapshotReads.get(number) ?? 0) + 1);
  };
  page.on('request', recordSnapshot);
  await page.goto(history.href);
  const before = await readVersions(page, api);
  assert.deepEqual(before.map(({ version, source }) => ({ version, source })), [
    { version: 2, source: 'excel' }, { version: 1, source: 'manual' },
  ]);
  const panel = page.getByRole('tabpanel', { name: /版本历史$/u });
  await panel.getByRole('heading', { name: '产品历史', exact: true }).waitFor();
  await panel.getByRole('complementary', { name: '代工厂库存', exact: true }).waitFor();
  const preview = panel.getByRole('img', { name: '外包装新增图片', exact: true });
  await preview.waitFor();
  assert.ok(await preview.evaluate(async node => {
    if (!(node instanceof window.HTMLImageElement)) return false;
    await node.decode();
    return node.naturalWidth > 0;
  }));
  await page.screenshot({ path: join(out, 'product-version-history.png'), animations: 'disabled' });
  await panel.getByRole('button', { name: '对比第 1 版', exact: true }).click();
  const comparison = page.getByRole('dialog', { name: '版本对比', exact: true });
  await comparison.getByText(expectedName, { exact: true }).waitFor();
  await comparison.getByText('合成验收 Excel 更新', { exact: true }).waitFor();
  page.off('request', recordSnapshot);
  assert.deepEqual([...snapshotReads.entries()].sort(([left], [right]) => left - right), [[1, 1], [2, 1]]);
  await page.screenshot({ path: join(out, 'product-version-comparison.png'), animations: 'disabled' });
  await comparison.getByRole('button', { name: '恢复为新版本', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: /^恢复第 1 版/u });
  await confirmation.getByRole('button', { name: /^取\s*消$/u }).click();
  assert.equal((await readVersions(page, api))[0]?.version, 2);
  await comparison.getByRole('button', { name: '恢复为新版本', exact: true }).click();
  await confirmation.getByRole('button', { name: '确认恢复', exact: true }).click();
  await page.getByText('已恢复为第 3 版', { exact: true }).waitFor();
  await page.getByRole('heading', { name: expectedName, exact: true, level: 1 }).waitFor();
  await page.reload();
  await page.getByRole('tab', { name: '版本历史', exact: true }).waitFor();
  const [current, ...previous] = await readVersions(page, api);
  assert.deepEqual(current, { version: 3, source: 'restore', restoredFrom: 1 });
  assert.deepEqual(previous, before);
  await checkReadOnlyHistory(buyer, history);
  return { recorded: previous.map(({ source }) => source), comparison: true, restoredAsVersion: current.version, buyerReadOnly: true };
}

async function readVersions(page: Page, url: URL): Promise<Version[]> {
  const response = await page.request.get(url.href);
  assert.ok(response.ok());
  const payload: { readonly items: readonly Version[] } = await response.json();
  return payload.items.map(({ version, source, restoredFrom }) => ({ version, source, restoredFrom }));
}

async function checkReadOnlyHistory(buyer: Page, url: URL) {
  await buyer.goto(url.href);
  const trigger = buyer.getByRole('button', { name: '对比第 1 版', exact: true });
  const comparison = buyer.getByRole('dialog', { name: '版本对比', exact: true });
  await trigger.click();
  await comparison.waitFor();
  assert.equal(await comparison.getByRole('button', { name: '恢复为新版本', exact: true }).count(), 0);
  await comparison.getByRole('button', { name: '关闭版本对比', exact: true }).click();
  await comparison.waitFor({ state: 'hidden' });
  await trigger.and(buyer.locator(':focus')).waitFor();
}
