import { readFile } from 'node:fs/promises';
import { ProductOverviewSchema, ProductPurchasesSchema, ProductStockSchema } from '@sw/contracts';
import { expect, it } from 'vitest';
import { open } from './helpers/product-workbook.js';

const fixture = new URL('../../../fixtures/demo/frontend-closeout.sql', import.meta.url);

it('产品概览的采购总数包含同款渠道，排除其他产品', async () => {
  const opened = await open();
  try {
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

it('采购沿用全角条码和渠道匹配，读取当前快照并保留在途来源', async () => {
  const opened = await open();
  try {
    await opened.handle.exec(await readFile(fixture, 'utf8'));
    await opened.handle.exec(`
      UPDATE order_lines SET barcode_raw = U&'\\FEFF２０９９００００００１０１－１\\2028', current_snapshot_id = 'current'
        WHERE id = 'ui-demo-line-pending';
      INSERT INTO order_line_snapshots (id, order_line_id, import_batch_id, import_row_id, data) VALUES
        ('current', 'ui-demo-line-pending', 'snapshot-batch', 'snapshot-row', '{"statusReported":{"value":"进行中"}}'),
        ('old', 'ui-demo-line-pending', 'snapshot-batch-old', 'snapshot-row-old', '{"statusReported":{"value":"已完成"}}');
      INSERT INTO factory_in_transit_rows (id, import_batch_id, factory_party_id, sheet_name, row_no, raw, fingerprint,
        link_status, created_at, updated_at, barcode_raw, qty_required)
      SELECT id, 'historical-transit-source', 'ui-demo-factory', '演示在途', 1, '{}', id, 'unlinked', now(), now(), barcode, 20
      FROM (VALUES ('exact', U&' ２０９９００００００１０１－\\+01CCF1 '), ('sibling', '2099000000101'),
        ('other', '2099000000101-1-2'), ('blank', ' '), ('missing', NULL)) AS fixture(id, barcode);
    `);
    const url = '/api/v1/products/ui-demo-cleanser-channel';
    const headers = { cookie: opened.buyer };
    const read = (suffix: string) => opened.app.inject({ url: url + suffix, headers });
    const [overviewResponse, allResponse, exactResponse] = await Promise.all([read(''), read('/purchases'), read('/purchases?scope=exact')]);
    for (const response of [overviewResponse, allResponse, exactResponse]) expect(response.statusCode, response.body).toBe(200);
    const overview = ProductOverviewSchema.parse(overviewResponse.json());
    const all = ProductPurchasesSchema.parse(allResponse.json());
    const exact = ProductPurchasesSchema.parse(exactResponse.json());
    expect(overview.cards.purchases).toMatchObject({ total: 4, open: 4, byReportedStatus: { '进行中': 1, '': 3 } });
    expect(all.rows.map(({ orderLine, channelMatch }) => [orderLine.id, channelMatch]).sort()).toEqual([
      ['ui-demo-line-arrival', 'sibling_channel'], ['ui-demo-line-buyer', 'exact'],
      ['ui-demo-line-chase', 'sibling_channel'], ['ui-demo-line-pending', 'exact'],
    ]);
    expect(exact.rows.map(({ orderLine }) => orderLine.id).sort()).toEqual(['ui-demo-line-buyer', 'ui-demo-line-pending']);
    expect(exact.byReportedStatus).toEqual({ '进行中': 1, '': 1 });
    expect(all.inTransit.map(({ row, channelMatch }) => [row.id, row.importBatchId, channelMatch]).sort()).toEqual([
      ['exact', 'historical-transit-source', 'exact'], ['sibling', 'historical-transit-source', 'sibling_channel'],
    ]);
    expect(exact.inTransit.map(({ row }) => row.id)).toEqual(['exact']);
  } finally {
    await opened.close();
  }
});

it('采购明细在没有采购单号时仍返回单号类型和供应商', async () => {
  const opened = await open();
  try {
    await opened.handle.exec(await readFile(fixture, 'utf8'));
    await opened.handle.exec(`
      UPDATE purchase_orders
      SET po_raw = NULL, po_norm = NULL, po_format = 'NONE', supplier_raw = '演示采购供应商'
      WHERE id = 'ui-demo-po-pending';
    `);
    const response = await opened.app.inject({
      url: '/api/v1/products/ui-demo-cleanser-channel/purchases?scope=exact',
      headers: { cookie: opened.buyer },
    });
    expect(response.statusCode, response.body).toBe(200);
    const purchases = ProductPurchasesSchema.parse(response.json());
    const row = purchases.rows.find(({ orderLine }) => orderLine.id === 'ui-demo-line-pending');
    expect(row?.orderLine).toMatchObject({
      po: { id: 'ui-demo-po-pending', poRaw: null, poFormat: 'NONE' },
      supplier: { id: 'ui-demo-factory', rawName: '演示采购供应商' },
    });
  } finally {
    await opened.close();
  }
});

it('库存按双向已审核编码及活动快照读摘要，明细保留原始单元格', async () => {
  const opened = await open();
  try {
    await opened.handle.exec(await readFile(fixture, 'utf8'));
    await opened.handle.exec(`
      UPDATE code_links SET from_code_id = to_code_id, to_code_id = from_code_id WHERE id = 'ui-demo-stock-link';
      INSERT INTO item_codes (id, created_at, updated_at, code_type, code_raw, code_norm, status)
        VALUES ('pending-code', now(), now(), 'other', 'PENDING', 'PENDING', 'active');
      INSERT INTO code_links (id, created_at, updated_at, from_code_id, to_code_id, status)
        VALUES ('pending-link', now(), now(), 'ui-demo-barcode', 'pending-code', 'pending');
      INSERT INTO import_batches (id, created_at, updated_at, file_id, template, factory_party_id, status, source_key,
        file_meta, stats, decisions, created_by, committed_by, committed_at, superseded_at)
      SELECT 'old-stock-batch', created_at, updated_at, 'old-file', template, factory_party_id, status, source_key,
        file_meta, stats, decisions, created_by, committed_by, committed_at - interval '1 day', committed_at
      FROM import_batches WHERE id = 'ui-demo-stock-batch';
      INSERT INTO factory_stock_rows (id, import_batch_id, factory_party_id, sheet_name, row_no, raw, fingerprint,
        link_status, created_at, updated_at, item_code_raw, item_code_norm, qty_on_hand)
      SELECT id, batch, 'ui-demo-factory', '演示库存', 3, raw::jsonb, id, 'unlinked', now(), now(), code, code, qty
      FROM (VALUES
        ('stock-old', 'old-stock-batch', 'UI-DEMO-STOCK', '{}', 40),
        ('stock-empty', 'ui-demo-stock-batch', 'UI-DEMO-STOCK', '{}', NULL),
        ('stock-legacy', 'ui-demo-stock-batch', NULL, '{"itemCodeRaw":{"value":" ＵＩ－ＤＥＭＯ－ＳＴＯＣＫ "}}', NULL),
        ('stock-explicit-null', 'ui-demo-stock-batch', 'UI-DEMO-STOCK', '{"itemCodeRaw":{"value":null}}', 10),
        ('stock-pending', 'ui-demo-stock-batch', 'PENDING', '{}', 50)
      ) AS fixture(id, batch, code, raw, qty);
    `);
    const url = '/api/v1/products/ui-demo-cleanser';
    const headers = { cookie: opened.buyer };
    const [overviewResponse, stockResponse] = await Promise.all([
      opened.app.inject({ url, headers }), opened.app.inject({ url: `${url}/stock`, headers }),
    ]);
    for (const response of [overviewResponse, stockResponse]) expect(response.statusCode, response.body).toBe(200);
    const overview = ProductOverviewSchema.parse(overviewResponse.json());
    const stock = ProductStockSchema.parse(stockResponse.json());
    expect(overview.cards.stock).toMatchObject({ kind: 'linked', rowCount: 3, total: { value: null, missingReason: 'no_matching_record' } });
    expect(stock.factory.rows.map(({ id }) => id).sort()).toEqual(['stock-empty', 'stock-legacy', 'ui-demo-stock-row']);
    expect(stock.factory.total).toMatchObject({ value: null, missingReason: 'no_matching_record' });
  } finally {
    await opened.close();
  }
});

it('不相关订单的旧阶段值不影响当前产品的采购和库存查询', async () => {
  const opened = await open();
  try {
    await opened.handle.exec(await readFile(fixture, 'utf8'));
    await opened.handle.exec("UPDATE order_lines SET stage = 'retired_stage' WHERE id = 'ui-demo-line-no-date'");
    const url = '/api/v1/products/ui-demo-cleanser';
    const headers = { cookie: opened.buyer };
    const responses = await Promise.all(['', '/purchases', '/stock', '/materials'].map((suffix) => opened.app.inject({ url: url + suffix, headers })));
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200, 200]);
  } finally {
    await opened.close();
  }
});
