import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import type { ProductCard } from '../../packages/contracts/src/index.js';
import { catalogViewOf, catalogViewSearch } from '../../apps/web/src/pages/products/product-catalog-url.js';
import { thumbnailSrc } from '../../apps/web/src/pages/products/product-cards.js';
import { ProductShowcase } from '../../apps/web/src/pages/products/product-showcase.js';
import {
  initialColumnWidths,
  MAX_COLUMN_WIDTH,
  nextColumnWidth,
  ProductTable,
  PRODUCT_COLUMN_SPECS,
  tableScrollWidth,
  widthOf,
} from '../../apps/web/src/pages/products/product-table.js';

const requireWeb = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const react = requireWeb('react');
const server = requireWeb('react-dom/server');
const router = requireWeb('react-router');

const BASE: ProductCard = {
  id: 'product-1',
  skuName: '海葡萄面膜',
  filingName: null,
  barcodeRaw: '6975001',
  isChannelVariant: false,
  netContent: '25ml',
  casePack: '10片/盒',
  thumbnail: null,
  openPurchaseLines: { allChannels: 3, reportedInProgress: 2 },
  factoryStock: {
    value: null,
    missingReason: 'no_source',
    provenance: { kind: 'system', rule: 'factory-stock', at: '2026-11-01T00:00:00.000Z' },
  },
  bomPartCount: null,
  materialLinkCoverage: null,
  contactsAssigned: 1,
};

const FULL: ProductCard = {
  ...BASE,
  id: 'product-2',
  filingName: '海葡萄补水面膜',
  filingNo: '合成备案编号A-002',
  barcodeRaw: '6975002',
  isChannelVariant: true,
  thumbnail: { fileId: 'file-9' },
  factoryStock: { value: 12.5, provenance: { kind: 'system', rule: 'factory-stock', at: '2026-11-01T00:00:00.000Z' } },
  bomPartCount: 4,
  materialLinkCoverage: { linked: 2, total: 3 },
  contactsAssigned: 0,
  ownerName: '合成负责人',
};

const detailLabels = ['采购中', '工厂库存', 'BOM', '物料关联', '联系人'];

it('旧卡片链接沿用橱窗且保留搜索和页码', () => {
  const search = new URLSearchParams('view=card&q=6975002&page=2');
  const view = catalogViewOf(search.get('view')).key;
  expect(view).toBe('showcase');
  expect(Object.fromEntries(new URLSearchParams(catalogViewSearch(search.toString(), view)))).toEqual({
    view: 'showcase', q: '6975002', page: '2',
  });
  expect(catalogViewOf(null).key).toBe('table');
});

describe('产品列表图片', () => {
  it('有缩略图时拼 /files/<fileId>，没有缩略图返回 null 走占位', () => {
    expect(thumbnailSrc(null)).toBeNull();
    expect(thumbnailSrc({ fileId: 'abc-123' })).toBe('/files/abc-123');
    expect(thumbnailSrc({ fileId: 'a/b?c' })).toBe('/files/a%2Fb%3Fc');
    expect(thumbnailSrc(FULL.thumbnail)).toBe('/files/file-9');
  });
});

describe('产品表格列宽', () => {
  it('品名和条码保留足够宽度，所有列宽不小于各自最小值', () => {
    expect(PRODUCT_COLUMN_SPECS.map((spec) => spec.title)).toEqual([
      'SKU 名称', '条码', '备案名', '备案编号', '净含量', '箱规', '负责人', '规格',
    ]);
    const name = PRODUCT_COLUMN_SPECS.find((spec) => spec.key === 'skuName');
    const barcode = PRODUCT_COLUMN_SPECS.find((spec) => spec.key === 'barcodeRaw');
    expect(name?.width).toBeGreaterThanOrEqual(160);
    expect(barcode?.width).toBeGreaterThanOrEqual(120);
    expect(PRODUCT_COLUMN_SPECS.every((spec) => spec.width >= spec.minWidth && spec.minWidth > 0)).toBe(true);
  });

  it('手机端保留品名和条码两列', () => {
    const hidden = PRODUCT_COLUMN_SPECS.filter((spec) => spec.isPhoneHidden).map((spec) => spec.key);
    expect(hidden).toEqual(['filingName', 'filingNo', 'netContent', 'casePack', 'ownerName', 'spec']);
  });

  it('初始宽度等于设计宽度，表格最小宽度按可见列求和', () => {
    const widths = initialColumnWidths();
    expect(PRODUCT_COLUMN_SPECS.map((spec) => widthOf(widths, spec))).toEqual(PRODUCT_COLUMN_SPECS.map((spec) => spec.width));
    expect(tableScrollWidth(widths)).toBeLessThanOrEqual(1040);
  });

  it('拖动后表格最小宽度跟随列宽变化，缺列回落到设计宽度', () => {
    const initial = initialColumnWidths();
    const sku = specOf('skuName');
    const widths = { ...initial, skuName: sku.width + 60 };
    expect(widthOf(widths, sku)).toBe(sku.width + 60);
    expect(tableScrollWidth(widths)).toBe(tableScrollWidth(initial) + 60);
    const barcode = specOf('barcodeRaw');
    expect(widthOf({}, barcode)).toBe(barcode.width);
  });

  it('拖动列宽夹在最小值和最大值之间，并取整', () => {
    expect(nextColumnWidth({ startWidth: 240, deltaX: 60, minWidth: 120 })).toBe(300);
    expect(nextColumnWidth({ startWidth: 240, deltaX: -1000, minWidth: 120 })).toBe(120);
    expect(nextColumnWidth({ startWidth: 240, deltaX: 1000, minWidth: 72 })).toBe(MAX_COLUMN_WIDTH);
    expect(nextColumnWidth({ startWidth: 240, deltaX: 10.4, minWidth: 72 })).toBe(250);
    expect(nextColumnWidth({ startWidth: MAX_COLUMN_WIDTH, deltaX: 100, minWidth: 72 })).toBe(MAX_COLUMN_WIDTH);
  });
});

describe('产品表格渲染', () => {
  it('表格显示基础档案和缩略图，SKU 通过唯一链接下钻，桌面端可拖动列宽', () => {
    const html = markup(h(ProductTable, { items: [BASE, FULL] }));
    expect(html).toContain('ant-table');
    expect(html).toContain('href="/products/product-1"');
    expect(html.match(/href="\/products\/product-2"/g)).toHaveLength(1);
    expect(html).toContain('待补充');
    expect(html).toContain('合成负责人');
    expect(html).toContain('未指定');
    expect(html).toContain('合成备案编号A-002');
    expect(html).toContain('渠道装');
    for (const spec of PRODUCT_COLUMN_SPECS) expect(html).toContain(spec.title);
    for (const label of detailLabels) expect(html).not.toContain(label);
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-label="调整SKU 名称列宽"');
    expect(html).not.toContain('ant-table-row-expand-icon');
    expect(html).toMatch(/src="\/files\/file-9" alt="" width="40" height="40"/);
    expect(html).toContain('aria-label="产品档案列表" tabindex="0"');
  });

  it('没有缩略图时显示占位，保留商品链接', () => {
    const html = markup(h(ProductTable, { items: [BASE] }));
    expect(html).toContain('lucide-image-off');
    expect(html).toContain('href="/products/product-1"');
    expect(html).not.toContain('/files/');
  });
});

it('列表标出精确条码并保留同批相关结果', () => {
  const props = { items: [BASE, FULL], exactBarcode: BASE.barcodeRaw };
  const html = markup(h(ProductTable, props));
  expect(html.match(/条码精确匹配/g)).toHaveLength(1);
  expect(html.indexOf('href="/products/product-1"')).toBeLessThan(html.indexOf('href="/products/product-2"'));
  expect(html).toContain('href="/products/product-2"');
});

it('橱窗使用既有商品详情链接，外包装优先、其次内包装，无图时显示包装占位', () => {
  const outer = { slot: 'outer' as const, fileId: 'outer-file' };
  const inner = { slot: 'inner' as const, fileId: 'inner-file' };
  const items = [
    { ...BASE, packagingImages: [inner, outer], thumbnail: inner },
    { ...FULL, packagingImages: [inner], thumbnail: inner },
    { ...BASE, id: 'product-3' },
  ];
  const html = markup(h(ProductShowcase, { items, exactBarcode: BASE.barcodeRaw }));
  expect(html).toContain('aria-label="产品橱窗"');
  expect(html.match(/href="\/products\/product-[123]"/g)).toEqual(items.map(item => `href="/products/${item.id}"`));
  expect([...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map(([, src]) => src)).toEqual(['/files/outer-file', '/files/inner-file']);
  expect(html).toContain('暂无包装图');
  expect(html).toContain('合成负责人');
});

function markup(node: unknown): string {
  const html = server.renderToStaticMarkup(react.createElement(router.MemoryRouter, { children: node }));
  if (typeof html !== 'string') throw new Error('没有渲染出 HTML');
  return html;
}

function h(type: unknown, props: unknown): unknown {
  return react.createElement(type, props);
}

function specOf(key: string) {
  const found = PRODUCT_COLUMN_SPECS.find((spec) => spec.key === key);
  if (found === undefined) throw new Error(`没有这一列：${key}`);
  return found;
}
