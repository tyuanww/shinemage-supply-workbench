import assert from 'node:assert/strict';
import { URLSearchParams } from 'node:url';
import {
  DeliveryRiskPageSchema, LatestNotesSchema, LineTimelineSchema, OrderLineDetailSchema, OrderLineRowSchema,
  ProductListSchema, ProductOverviewSchema, ProductPurchasesSchema, ProductStockSchema,
  TodayPageResponseSchema, TodayResponseSchema, listResponseSchema, type ProductPurchases,
} from '../../packages/contracts/dist/index.js';

const lineId = 'inbox-risk-split';
const batchId = 'inbox-risk-split:2';
const productId = 'ui-demo-cleanser-channel';
const barcode = '2099000000101-1';
const productName = '演示净润洁面乳渠道装';
const stockRowId = 'ui-demo-stock-row';
const siblingId = 'ui-demo-line-chase';
const productPath = `/api/v1/products/${productId}`;
const stockProductPath = '/api/v1/products/ui-demo-cleanser';
const linePath = `/api/v1/lines/${lineId}`;
const listPath = '/api/v1/products?cover=packaging&owners=1&filing=1';
const linesSchema = listResponseSchema(OrderLineRowSchema);

export type ReadOptions<T> = { readonly body?: object; readonly observe?: (value: T) => unknown };
export type ScenarioRead = <T>(step: string, path: string, validate: (body: unknown) => T, options?: ReadOptions<T>) => Promise<T>;
type Scenario = (read: ScenarioRead) => Promise<unknown>;

function sample<T, R>(schema: { parse(body: unknown): T }, observe: (body: T) => R) {
  return (body: unknown) => observe(schema.parse(body));
}

function risk(path: string, shouldFindSplit = false): Scenario {
  return async (read) => read('list', path, sample(DeliveryRiskPageSchema, ({ page, items }) => {
    assert.ok(page.total > 0 && items.length > 0);
    const splitVisible = items.some((row) => row.batchId === batchId);
    if (shouldFindSplit) assert.ok(splitVisible, 'The late unassigned risk page should show SYN-RISK-1000');
    return { total: page.total, returned: items.length, splitVisible };
  }));
}

async function batchDetail(read: ScenarioRead) {
  await Promise.all([
    read('detail', linePath + '?store=unassigned', sample(OrderLineDetailSchema, ({ line, po, batches }) => {
      assert.equal(line.id, lineId);
      assert.equal(po.poRaw, 'SYN-RISK-1000');
      const received = batches.find((batch) => batch.id === 'inbox-risk-split:1');
      const open = batches.find((batch) => batch.id === batchId);
      assert.equal(received?.plannedQty, 600);
      assert.equal(received?.receivedQty, 600);
      assert.equal(open?.plannedQty, 400);
      return { lineId: line.id, batches: batches.length, received: received.receivedQty, remaining: open.plannedQty };
    })),
    read('timeline', linePath + '/timeline', sample(LineTimelineSchema, ({ events }) => ({ events: events.length }))),
  ]);
  await readNotes(read, [lineId]);
}

function catalog({ keyword, shouldFindProduct = false }: { readonly keyword?: string; readonly shouldFindProduct?: boolean } = {}): Scenario {
  const path = keyword === undefined ? listPath : listPath + '&q=' + encodeURIComponent(keyword);
  return async (read) => read('list', path, sample(ProductListSchema, ({ items, groups, page }) => {
    assert.ok(items.length > 0 && page.total > 0);
    const target = items.find((item) => item.id === productId);
    if (shouldFindProduct) {
      assert.equal(target?.barcodeRaw, barcode);
      assert.equal(target?.skuName, productName);
    }
    return { total: page.total, returned: items.length, groups: groups.length, targetVisible: target !== undefined };
  }));
}

function overview({ id, code, name, expectedMatches, expectedOpen }: {
  readonly id: string; readonly code: string; readonly name: string;
  readonly expectedMatches: number; readonly expectedOpen: number;
}): Scenario {
  return async (read) => read('detail', '/api/v1/products/' + id + '?owners=1', sample(ProductOverviewSchema, ({ product, cards }) => {
    assert.equal(product.id, id);
    assert.equal(product.barcodeRaw, code);
    assert.equal(product.skuName.value, name);
    const purchaseStageTotal = Object.values(cards.purchases.byStage).reduce((a, b) => a + b, 0);
    assert.equal(purchaseStageTotal, expectedMatches);
    assert.equal(cards.purchases.total, expectedMatches);
    assert.equal(cards.purchases.open, expectedOpen);
    return {
      id: product.id, purchaseTotal: cards.purchases.total, purchaseOpen: cards.purchases.open, purchaseStageTotal,
      stockKind: cards.stock.kind,
    };
  }));
}

function purchases(scope: ProductPurchases['scope']): Scenario {
  return async (read) => read('rows', productPath + '/purchases?scope=' + scope,
    sample(ProductPurchasesSchema, (body) => {
      assert.equal(body.scope, scope);
      const ids = body.rows.map(({ orderLine }) => orderLine.id);
      assert.ok(ids.includes(lineId), 'The split fulfillment order should match the channel barcode');
      assert.equal(ids.includes(siblingId), scope === 'all_channels');
      assert.ok(!ids.includes('ui-demo-line-no-date'), 'Other product leaked into the result');
      return { rows: body.rows.length, inTransit: body.inTransit.length, splitOrder: true, siblingOrder: ids.includes(siblingId) };
    }));
}

async function stock(read: ScenarioRead) {
  await read('records', stockProductPath + '/stock', sample(ProductStockSchema, ({ factory }) => {
    assert.equal(factory.rows.find((row) => row.id === stockRowId)?.payload.qtyOnHand?.value, 320);
    assert.equal(factory.total?.value, 320);
    return { rows: factory.rows.length, codeLinks: factory.viaCodeLinks.length, total: factory.total?.value };
  }));
}

const pageSize = 200;
const actionPageSize = 100;
const hiddenDeliveryStages = new Set(['done', 'cancelled']);

type StoreDelivery = { readonly store: 'all' | 'unassigned'; readonly buyer: boolean; readonly deliveryWorkspace: boolean };

function storeDelivery({ store, buyer, deliveryWorkspace }: StoreDelivery): Scenario {
  return async (read) => {
    const [ids] = await Promise.all([readDeliveryLines({ read, store, buyer, deliveryWorkspace }), readDeliveryToday(read)]);
    await Promise.all(Array.from({ length: Math.ceil(ids.length / pageSize) }, (_item, index) =>
      readNotes(read, ids.slice(index * pageSize, (index + 1) * pageSize))));
  };
}

async function readDeliveryLines({ read, store, buyer, deliveryWorkspace }: StoreDelivery & { readonly read: ScenarioRead }) {
  const page = (number: number) => {
    const params = new URLSearchParams({ lane: 'finished', store, page: String(number), pageSize: String(pageSize) });
    if (buyer) params.set('buyer', 'me');
    params.set('includeDeliveryRequirements', 'true');
    if (deliveryWorkspace) params.set('deliveryWorkspace', 'true');
    return read(number === 1 ? 'lines-first-page' : 'lines-additional-page', '/api/v1/lines?' + params,
      (body) => {
        assert.ok(typeof body === 'object' && body !== null);
        const { deliveryOaOptions, ...raw }: { readonly deliveryOaOptions?: unknown } = body;
        const list = linesSchema.parse(raw);
        if (deliveryWorkspace && number === 1) {
          assert.ok(Array.isArray(deliveryOaOptions) && deliveryOaOptions.every((value) => typeof value === 'string'));
          assert.equal(new Set(deliveryOaOptions).size, deliveryOaOptions.length);
        } else {
          assert.equal(deliveryOaOptions, undefined);
        }
        return { ...list, deliveryOaOptions };
      }, {
        observe: ({ items, page: listed, deliveryOaOptions }) => ({
          total: listed.total, page: listed.page, returned: items.length,
          active: items.filter((row) => !hiddenDeliveryStages.has(row.stage)).length,
          deliveryOaOptions,
        }),
      });
  };
  const first = await page(1);
  assert.ok(first.page.total > 0);
  const secondAndLater = await Promise.all(Array.from({ length: Math.ceil(first.page.total / pageSize) - 1 },
    (_item, index) => page(index + 2)));
  const rows = [first, ...secondAndLater].flatMap(({ items }) => items);
  assert.equal(rows.length, first.page.total);
  assert.ok(rows.some((row) => row.id === lineId), 'The store must include SYN-RISK-1000');
  const active = rows.filter((row) => !hiddenDeliveryStages.has(row.stage));
  if (deliveryWorkspace) assert.equal(active.length, rows.length);
  return active.map((row) => row.id);
}

async function readDeliveryToday(read: ScenarioRead) {
  const today = await read('today', '/api/v1/today?scope=all', (raw) => TodayResponseSchema.parse(raw),
    { observe: ({ items, truncated }) => ({ items: items.length, truncated }) });
  if (!today.truncated) return;
  const page = (number: number) => read('today-additional-page', `/api/v1/today?scope=all&page=${number}&pageSize=${actionPageSize}`,
    (raw) => TodayPageResponseSchema.parse(raw), { observe: ({ items, paging }) => ({ items: items.length, total: paging.total }) });
  const firstPage = Math.floor(today.items.length / actionPageSize) + 1;
  const first = await page(firstPage);
  const remaining = Math.ceil(first.paging.total / actionPageSize) - firstPage;
  const later = await Promise.all(Array.from({ length: Math.max(0, remaining) }, (_item, index) => page(firstPage + index + 1)));
  const ids = new Set([today, first, ...later].flatMap(({ items }) => items.map(({ id }) => id)));
  assert.equal(ids.size, first.paging.total);
}

function readNotes(read: ScenarioRead, ids: readonly string[]) {
  return read('latest-notes', '/api/v1/follow-ups/latest-notes',
    sample(LatestNotesSchema, ({ items }) => ({ notes: items.length, lineIds: ids.length })), {
      body: { orderLineIds: ids },
    });
}

export const createScenarios = (deliveryWorkspace: boolean) => ({
  'today-risk': risk('/api/v1/today/risk?store=all'),
  'today-risk-filtered': risk('/api/v1/today/risk?store=unassigned&reason=late', true),
  'store-delivery': storeDelivery({ store: 'all', buyer: false, deliveryWorkspace }),
  'store-delivery-filtered': storeDelivery({ store: 'unassigned', buyer: true, deliveryWorkspace }),
  'batch-detail': batchDetail,
  'product-table': catalog(),
  'product-showcase': catalog(),
  'product-name': catalog({ keyword: productName, shouldFindProduct: true }),
  'product-barcode': catalog({ keyword: barcode, shouldFindProduct: true }),
  'product-overview': overview({ id: productId, code: barcode, name: productName, expectedMatches: 5, expectedOpen: 4 }),
  'product-overview-other': overview({
    id: 'ui-demo-cream', code: '2099000000200', name: '演示清润面霜', expectedMatches: 1, expectedOpen: 1,
  }),
  'product-purchases': purchases('all_channels'),
  'product-purchases-exact': purchases('exact'),
  'product-stock': stock,
} satisfies Record<string, Scenario>);
