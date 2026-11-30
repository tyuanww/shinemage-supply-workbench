import { readFile } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { open } from './helpers/product-workbook.js';

it('产品概览的采购总数包含同款渠道，排除其他产品', async () => {
  const opened = await open();
  try {
    const fixture = new URL('../../../fixtures/demo/frontend-closeout.sql', import.meta.url);
    await opened.handle.exec(await readFile(fixture, 'utf8'));
    const headers = { cookie: opened.buyer };
    const totals = [];
    for (const product of [
      { id: 'ui-demo-cleanser', total: 4, exact: 2, stock: 320 },
      { id: 'ui-demo-cream', total: 1, exact: 1, stock: null },
    ]) {
      const url = `/api/v1/products/${product.id}`;
      const [overview, allChannels, exact, stock] = await Promise.all([
        opened.app.inject({ method: 'GET', url, headers }),
        opened.app.inject({ method: 'GET', url: `${url}/purchases?scope=all_channels`, headers }),
        opened.app.inject({ method: 'GET', url: `${url}/purchases?scope=exact`, headers }),
        opened.app.inject({ method: 'GET', url: `${url}/stock`, headers }),
      ]);
      for (const response of [overview, allChannels, exact, stock]) expect(response.statusCode).toBe(200);
      const cards = overview.json().cards;
      expect(allChannels.json().rows).toHaveLength(product.total);
      expect(exact.json().rows).toHaveLength(product.exact);
      expect(cards.purchases.byStage).toEqual(allChannels.json().byStage);
      const factory = stock.json().factory;
      if (product.stock === null) {
        expect(cards.stock).toMatchObject({ kind: 'missing' });
        expect(factory).toMatchObject({ rows: [], total: null });
      } else {
        expect(cards.stock).toMatchObject({ kind: 'linked', rowCount: 1, total: { value: product.stock } });
        expect(factory.rows).toHaveLength(1);
        expect(factory.total).toMatchObject({ value: product.stock });
      }
      totals.push(cards.purchases.total);
    }
    expect(totals).toEqual([4, 1]);
  } finally {
    await opened.close();
  }
});
