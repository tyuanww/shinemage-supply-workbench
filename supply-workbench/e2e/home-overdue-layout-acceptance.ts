import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';
import { writeAcceptanceJson } from './acceptance-diagnostics.ts';
import { seedDemoFixture } from './procurement-today-acceptance.ts';

const home = '/home?signal=overdue';
const prefix = '合成逾期事项';

export async function checkHomeOverdueLayout({ page, origin, out }: {
  readonly page: Page;
  readonly origin: URL;
  readonly out: string;
}) {
  seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout.sql', import.meta.url));
  const measurements = [];
  try {
    const register = page.getByRole('region', { name: '事项跟踪明细', exact: true });
    for (const [width, height] of [[1920, 1080], [1440, 720], [390, 844], [320, 780]] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(new URL(home, origin).href);
      await register.getByRole('status').filter({ hasText: /^18 件$/u }).waitFor();
      await page.evaluate(() => document.fonts.ready.then(() => undefined));

      if (width >= 992) {
        const progress = page.getByRole('region', { name: '新品开发进度', exact: true });
        const ranking = page.getByRole('region', { name: '新品项目分工', exact: true });
        await ranking.waitFor();
        const [left, upperRight, lowerRight] = await Promise.all([
          register.boundingBox(), progress.boundingBox(), ranking.boundingBox(),
        ]);
        assert.ok(left && upperRight && lowerRight, '两列都应完整显示');
        assert.ok(Math.abs(left.y - upperRight.y) < 1, '两列顶边应对齐');
        assert.ok(Math.abs(left.y + left.height - lowerRight.y - lowerRight.height) < 1, '两列底边应对齐');
        if (width === 1920) {
          await page.locator('.director-board').screenshot({ path: join(out, 'home-aligned-columns.png'), animations: 'disabled' });
        }
      }

      for (const [pageNumber, expectedRows, lastIndex] of [[1, 10, 10], [2, 8, 18]] as const) {
        const pagination = register.locator('.ant-pagination');
        assert.equal(await pagination.getByTitle('3', { exact: true }).count(), 0, '18 条事项应为两页');
        if (pageNumber !== 1) {
          await pagination.getByTitle(String(pageNumber), { exact: true }).click();
          await page.waitForURL((url) => url.searchParams.get('signal') === 'overdue'
            && Number(url.searchParams.get('page') ?? 1) === pageNumber);
        }
        const rows = register.getByRole('row').filter({ has: page.getByRole('button', { name: new RegExp(prefix, 'u') }) });
        const last = rows.last();
        await last.getByRole('button', { name: new RegExp(`${prefix} ${String(lastIndex).padStart(2, '0')} ·`, 'u') }).waitFor();
        assert.equal(await rows.count(), expectedRows);
        assert.equal(await rows.getByText('已逾期', { exact: true }).count(), expectedRows);

        const layout = await last.evaluate((row) => {
          const card = row.closest('.ant-card');
          const body = row.closest('.ant-card-body');
          const pagination = card?.querySelector('.ant-pagination');
          const viewport = row.closest('.ant-table-body, .ant-table-content');
          if (!card || !body || !pagination || !viewport) throw new Error('缺少事项卡片、分页或表格');
          const bottom = (element: Element) => element.getBoundingClientRect().bottom;
          return {
            blankAfterPagination: Math.round(bottom(card) - bottom(pagination)),
            expectedPadding: parseFloat(getComputedStyle(body).paddingBlockEnd)
              + parseFloat(getComputedStyle(pagination).marginBlockEnd)
              + parseFloat(getComputedStyle(card).borderBlockEndWidth),
            clippedLastRow: Math.max(0, Math.round(bottom(row) - bottom(viewport))),
            pageOverflow: document.documentElement.scrollWidth > window.innerWidth,
          };
        });
        measurements.push({ width, height, pageNumber, rows: expectedRows, ...layout });
        if (width === 1920 || width === 390) {
          await register.screenshot({ path: join(out, `home-overdue-${width}-page-${pageNumber}.png`), animations: 'disabled' });
        }
      }
      await register.locator('.ant-pagination').getByTitle('1', { exact: true }).click();
      await page.waitForURL(new URL(home, origin).href);
      await register.getByRole('button', { name: /^合成逾期事项 10 ·/u }).waitFor();
    }
    await writeAcceptanceJson(join(out, 'home-overdue-layout.json'), { path: home, count: 18, measurements });
    const unexpectedBlank = measurements.filter(({ blankAfterPagination, expectedPadding }) => blankAfterPagination > expectedPadding + 1);
    assert.deepEqual(unexpectedBlank.map(({ width, pageNumber, blankAfterPagination, expectedPadding }) =>
      `${width}px 第${pageNumber}页 ${blankAfterPagination}px（内边距 ${expectedPadding}px）`), [], '事项分页下方应只有正常内边距');
    const clipped = measurements.filter(({ clippedLastRow }) => clippedLastRow > 1);
    assert.deepEqual(clipped.map(({ width, pageNumber, clippedLastRow }) => `${width}px 第${pageNumber}页裁切 ${clippedLastRow}px`),
      [], '用页面滚动可以看到每页最后一行');
    assert.ok(measurements.every(({ pageOverflow }) => !pageOverflow), '页面不应横向溢出');
    return { path: home, count: 18, pages: [10, 8], viewports: [1920, 1440, 390, 320] };
  } finally {
    seedDemoFixture(new URL('../fixtures/demo/home-overdue-layout-cleanup.sql', import.meta.url));
  }
}
