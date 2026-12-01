import assert from 'node:assert/strict';
import type { Locator, Page } from '../../node_modules/.pnpm/node_modules/playwright/index.js';
import { sidebarLink, sidebarNavigation } from '../sidebar.ts';
import type { Action, Milestone } from './browser-measure.ts';

const splitLine = 'inbox-risk-split';
const splitBatch = splitLine + ':2';
const splitPo = 'SYN-RISK-1000';
const buyerName = '采购甲';
const baseProduct = 'ui-demo-cleanser';
const channelProduct = baseProduct + '-channel';
const barcode = '2099000000101-1';
const name = '演示净润洁面乳';
const fullName = name + '渠道装';
const productApi = '/api/v1/products';
const riskSection = '[aria-label="交期风险待处理"]';
const riskRow = riskSection + ' tr[data-row-key="' + splitBatch + '"]';
const deliverySection = '[aria-label="按店铺交付结果"]';
const deliveryRow = (id: string) => deliverySection + ' tr[data-row-key="' + id + '"]';
const catalog = '[aria-label="产品查询结果"]';
const productLink = (id: string) => catalog + ' a[href="/products/' + id + '"]';
const purchaseRow = (id: string) => '#purchases tr[data-row-key="' + id + '"]';
const purchaseTrigger = (id: string) => purchaseRow(id) + ' button';
const dialog = '.dossier-purchase-drawer';
const batchSelector = 'section[aria-label="批次"] .line-detail-batch';
const purchasePath = productApi + '/' + channelProduct + '/purchases';

export const browserActions = {
  risk: ['today-risk', 'today-risk-store', 'risk-to-batch-detail', 'batch-back-to-risk'],
  delivery: ['store-delivery', 'store-delivery-mine', 'store-delivery-late', 'delivery-to-order-detail', 'order-back-to-delivery'],
  products: [
    'catalog-table', 'catalog-showcase', 'product-name-search', 'product-exact-barcode-search', 'product-overview', 'product-purchases',
    'product-purchase-record-sibling', 'product-purchase-to-order-sibling', 'order-back-to-product-purchase-sibling', 'close-product-purchase-sibling',
    'product-purchases-exact', 'product-purchase-stage', 'product-purchase-record-split', 'product-purchase-to-order-split',
    'order-back-to-product-purchase-split', 'close-product-purchase-split', 'product-back-to-catalog', 'product-stock',
  ],
};

type Journey = {
  readonly page: Page;
  readonly origin: URL;
  readonly useTouch: boolean;
  readonly fixtureDay: string;
  readonly run: (action: Action) => Promise<void>;
};

const shown = (selector: string, text?: string): Milestone => text === undefined ? { selector } : { selector, text };
const hidden = (selector: string): Milestone => ({ selector, absent: true });

async function click({ useTouch }: Journey, target: Locator) {
  if (useTouch) await target.tap();
  else await target.click();
}

async function navigateLink(journey: Journey, group: string, name: string): Promise<Locator> {
  const { page, useTouch } = journey;
  const drawer = page.getByRole('dialog', { name: '导航', exact: true });
  if (useTouch) await click(journey, page.getByRole('button', { name: '打开菜单', exact: true }));
  return sidebarLink(sidebarNavigation(useTouch ? drawer : page), group, name);
}

async function setUp(journey: Journey, pathname: string) {
  await journey.page.goto(new URL(pathname, journey.origin).href, { waitUntil: 'load' });
  await journey.page.locator('.today-action-rows[aria-busy=false]:not([inert])').waitFor();
}

export async function riskJourney(journey: Journey) {
  const { page, run } = journey;
  await setUp(journey, '/today');
  const main = page.getByRole('main');
  const entry = main.getByRole('link', { name: '交期风险', exact: true });
  const risk = page.getByRole('region', { name: '交期风险待处理', exact: true });
  await run({
    name: 'today-risk', control: entry,
    visible: [shown(riskSection + ' [role=status]', '批交期风险'), shown(riskSection + ' tbody tr[data-row-key]', '确认到货日')],
    required: ['/api/v1/today/risk'],
    verify: async () => ({ businessDate: await riskBusinessDate(risk) }),
  });
  const reason = risk.getByRole('combobox', { name: '交期风险原因', exact: true });
  // Narrow the reason before the store so large overdue fixtures do not hide the split order.
  await reason.selectOption('late');
  await risk.getByRole('status').waitFor();
  const store = risk.getByRole('combobox', { name: '风险店铺', exact: true });
  const trigger = page.locator(riskRow + ' a');
  await run({
    name: 'today-risk-store', change: () => store.selectOption('unassigned'),
    visible: [shown(riskRow, '未发 400 件'), hidden(riskSection + ' tr[data-row-key="inbox-risk-shop:1"]')],
    required: [/^\/api\/v1\/today\/risk\?.*store=unassigned/u],
    verify: async () => {
      assert.equal(await reason.inputValue(), 'late');
      await verifyRiskDates(page.locator(riskRow), journey.fixtureDay);
      return { businessDate: await riskBusinessDate(risk) };
    },
  });
  const address = page.url();
  await run({
    name: 'risk-to-batch-detail', control: trigger,
    visible: [shown('h1', splitPo), ...splitMilestones(), shown(batchSelector + ':focus h3', '第 2 批')],
    required: ['/api/v1/lines/' + splitLine],
    verify: async () => {
      verifyAddress(page, splitLine, 'unassigned');
      assert.equal(new URL(page.url()).searchParams.get('focusBatch'), splitBatch);
      await verifySplit(page);
    },
  });
  await run({
    name: 'batch-back-to-risk', control: page.getByRole('link', { name: '返回交期风险待处理', exact: true }),
    visible: [shown(riskRow + ' a:focus', '第 2 批'), shown(riskRow, '确认到货晚于需求')],
    verify: async () => { assert.equal(page.url(), address); },
  });
}

async function riskBusinessDate(risk: Locator): Promise<string> {
  const status = (await risk.getByRole('status').innerText()).match(/\d{4}-\d{2}-\d{2}/u)?.[0];
  assert.ok(status, '风险清单应显示业务日期');
  return status;
}

async function verifyRiskDates(row: Locator, fixtureDay: string) {
  const date = (ahead: number) => new Date(Date.parse(fixtureDay) + ahead * 86_400_000).toISOString().slice(0, 10);
  const text = (await row.innerText()).replace(/\s+/gu, ' ');
  for (const expected of ['第 2 批', '确认到货晚于需求', '负责人 ' + buyerName, '需求到货日 ' + date(1), '确认到货日 ' + date(2)]) {
    assert.ok(text.includes(expected), '风险批次缺少 ' + expected);
  }
}

function splitMilestones() {
  return [
    shown(batchSelector + ':has(h3) dd', '600 件'),
    shown(batchSelector + ':has(h3) dd', '400 件'),
  ];
}

async function verifySplit(page: Page) {
  const records = page.getByRole('region', { name: '批次', exact: true });
  const item = (sequence: number) => records.getByRole('listitem').filter({
    has: page.getByRole('heading', { name: '第 ' + sequence + ' 批', exact: true }),
  });
  const fact = (sequence: number, title: string) => item(sequence).locator('dt')
    .filter({ hasText: new RegExp('^' + title + '$', 'u') }).locator('xpath=following-sibling::dd[1]');
  assert.equal((await fact(1, '实收').innerText()).trim(), '600 件');
  assert.equal((await fact(2, '未发').innerText()).trim(), '400 件');
  assert.notEqual(await fact(2, '代工厂需求日').innerText(), await fact(2, '采购确认到货日').innerText());
  assert.equal(await records.getByRole('heading', { name: /^第 \d+ 批$/u }).count(), 2);
}

function verifyAddress(page: Page, lineId: string, store?: string) {
  const address = new URL(page.url());
  assert.equal(address.pathname, '/lines/' + lineId);
  if (store !== undefined) assert.equal(address.searchParams.get('store'), store);
}

export async function deliveryJourney(journey: Journey) {
  const { page, run } = journey;
  await setUp(journey, '/today');
  const entry = await navigateLink(journey, '采购履约', '按店铺交付');
  await run({
    name: 'store-delivery', control: entry,
    visible: [shown(deliverySection + ' [role=status]', '匹配'), shown(deliverySection + ' tbody .delivery-order-link')],
    required: ['/api/v1/lines'],
  });
  const scope = page.getByRole('combobox', { name: '事项范围', exact: true });
  const store = page.getByRole('combobox', { name: '店铺', exact: true });
  await scope.selectOption('mine');
  await page.waitForURL(url => url.searchParams.get('scope') === 'mine');
  const oldStoreRow = deliveryRow('inbox-risk-shop');
  const split = deliveryRow(splitLine);
  await page.locator(oldStoreRow).getByText(buyerName, { exact: true }).waitFor();
  await run({
    name: 'store-delivery-mine', change: () => store.selectOption('unassigned'),
    visible: [shown(deliverySection + ' [role=status]', '匹配'), shown(split, buyerName), hidden(oldStoreRow)],
    required: [/^\/api\/v1\/lines\?.*store=unassigned.*buyer=me/u],
    verify: async () => {
      assert.equal(await scope.inputValue(), 'mine');
      assert.equal(new URL(page.url()).searchParams.get('store'), 'unassigned');
    },
  });
  const late = page.getByRole('button', { name: /^确认日晚于需求/u });
  await run({
    name: 'store-delivery-late', control: late,
    visible: [shown('.delivery-metric[data-tone=danger][aria-pressed=true]'), shown(split, buyerName)],
    verify: async () => {
      assert.equal(new URL(page.url()).searchParams.get('deliveryView'), 'late');
      assert.equal(await page.locator(deliveryRow('ui-demo-line-chase')).count(), 0);
      assert.equal(await page.locator(deliveryRow('inbox-risk-shop')).count(), 0);
    },
  });
  const linkSelector = split + ' .delivery-order-link';
  const control = page.locator(linkSelector);
  const source = page.url();
  await run({
    name: 'delivery-to-order-detail', control, visible: [shown('h1', splitPo), ...splitMilestones()],
    required: ['/api/v1/lines/' + splitLine],
    verify: async () => { verifyAddress(page, splitLine, 'unassigned'); await verifySplit(page); },
  });
  await run({
    name: 'order-back-to-delivery', control: page.getByRole('link', { name: '返回按店铺交付', exact: true }),
    visible: [shown(linkSelector + ':focus'), shown(split, buyerName)],
    verify: async () => { assert.equal(page.url(), source); },
  });
}

function catalogView(view: 'table' | 'showcase') {
  return view === 'table' ? catalog + ' table' : catalog + ' [aria-label="产品橱窗"]';
}

export async function productJourney(journey: Journey) {
  const { page, run, useTouch } = journey;
  await setUp(journey, '/today');
  for (const [view, label] of [['table', '档案列表'], ['showcase', '橱窗']] as const) {
    const entry = await navigateLink(journey, '产品档案', label);
    await run({
      name: 'catalog-' + view, control: entry,
      visible: [shown(catalog + ' [role=status]', '款产品'), shown(catalogView(view) + ' a[href^="/products/"]')],
      required: [productApi],
      verify: async () => {
        assert.equal(new URL(page.url()).searchParams.get('view') ?? 'table', view);
        await page.getByRole('link', { name: '新建产品', exact: true }).waitFor();
      },
    });
    if (view === 'table') await setUp(journey, '/today');
  }
  const view = useTouch ? 'showcase' : 'table';
  if (!useTouch) {
    await click(journey, page.getByRole('tab', { name: '档案列表', exact: true }));
    await page.locator(catalogView(view)).waitFor();
  }
  await findAndOpenProduct(journey, view);
  await purchaseJourney(journey);
  await stockJourney(journey);
}

async function findAndOpenProduct(journey: Journey, view: 'table' | 'showcase') {
  const { page, run } = journey;
  const search = page.getByLabel('品名或条码', { exact: true });
  const submit = page.getByRole('button', { name: '搜索', exact: true });
  await search.fill(name);
  await run({
    name: 'product-name-search', control: submit,
    visible: [shown(catalogView(view)), shown(productLink(baseProduct)), shown(productLink(channelProduct)),
      hidden(productLink('ui-demo-cream'))],
    required: [/^\/api\/v1\/products\?.*q=/u],
    verify: async () => { assert.equal(new URL(page.url()).searchParams.get('q'), name); },
  });
  await search.fill(barcode);
  await run({
    name: 'product-exact-barcode-search', control: submit,
    visible: [shown(catalogView(view), '条码精确匹配'), shown(productLink(channelProduct), fullName)],
    required: [/^\/api\/v1\/products\?.*q=2099000000101-1/u],
    verify: async () => { assert.equal(new URL(page.url()).searchParams.get('q'), barcode); },
  });
  await run({
    name: 'product-overview', control: page.locator(productLink(channelProduct)),
    visible: [shown('h1', fullName), shown('[aria-label="备案资料"]', 'DEMO-001'),
      shown('[aria-label="包装规格"]', '12 件/箱'), shown('[aria-label="关联记录"] button', '采购订单'), shown('[aria-label="关联记录"] button', '全部渠道 · 5 行')],
    required: [productApi + '/' + channelProduct],
  });
}

async function purchaseJourney(journey: Journey) {
  const { page, run } = journey;
  const channelLine = 'ui-demo-line-buyer';
  const otherLine = 'ui-demo-line-chase';
  await run({
    name: 'product-purchases', control: page.getByRole('tab', { name: '采购', exact: true }),
    visible: [shown('#purchases [role=status]', '采购 5 行'), shown(purchaseTrigger(splitLine), splitPo),
      shown(purchaseRow(channelLine), '本条码'), shown(purchaseRow(otherLine), '同基础码')],
    required: [new RegExp(purchasePath + '\\?scope=all_channels$', 'u')],
    verify: async () => { assert.equal(await page.locator(purchaseRow('ui-demo-line-no-date')).count(), 0); },
  });
  await productOrder(journey, { lineId: otherLine, po: 'UI-DEMO-001', exact: false });
  const scope = page.getByRole('radiogroup', { name: '采购条码范围' }).getByText('只看本条码', { exact: true });
  await run({
    name: 'product-purchases-exact', control: scope,
    visible: [shown('#purchases [role=status]', '采购 3 行'), shown(purchaseTrigger(splitLine), splitPo),
      shown(purchaseTrigger(channelLine), 'UI-DEMO-005'), hidden(purchaseRow(otherLine))],
    required: [new RegExp(purchasePath + '\\?scope=exact$', 'u')],
    verify: async () => { assert.equal(new URL(page.url()).searchParams.get('scope'), 'exact'); },
  });
  const select = page.getByRole('combobox', { name: '采购阶段', exact: true });
  await click(journey, select);
  await run({
    name: 'product-purchase-stage', control: page.getByRole('option', { name: /^待发货.*行$/u }),
    visible: [shown('#purchases [role=status]', '采购 2 行'), shown(purchaseTrigger(splitLine), splitPo), hidden(purchaseRow('ui-demo-line-pending'))],
    verify: async () => { assert.equal(new URL(page.url()).searchParams.get('stage'), 'awaiting_shipment'); },
  });
  await productOrder(journey, { lineId: splitLine, po: splitPo, exact: true });
}

async function productOrder(journey: Journey, { lineId, po, exact }: {
  readonly lineId: string; readonly po: string; readonly exact: boolean;
}) {
  const { page, run } = journey;
  const name = exact ? 'split' : 'sibling';
  const trigger = purchaseTrigger(lineId);
  const drawer = page.getByRole('dialog', { name: '采购记录', exact: true });
  const order = drawer.getByRole('link', { name: '核对订单记录', exact: true });
  const source = page.url();
  await run({
    name: 'product-purchase-record-' + name, control: page.locator(trigger),
    visible: [shown(dialog, po), shown(dialog, '1,000'), shown(dialog, exact ? barcode : '同基础码')],
    verify: async () => { assert.equal(new URL(page.url()).searchParams.get('purchaseRecord'), lineId); },
  });
  const recordAddress = page.url();
  await run({
    name: 'product-purchase-to-order-' + name, control: order,
    visible: [shown('h1', po), ...(exact ? splitMilestones() : [shown(batchSelector + ' h3', '第 1 批')])],
    required: ['/api/v1/lines/' + lineId],
    verify: async () => { verifyAddress(page, lineId); if (exact) await verifySplit(page); },
  });
  await run({
    name: 'order-back-to-product-purchase-' + name, control: page.getByRole('link', { name: '返回产品采购', exact: true }),
    visible: [shown(dialog + ' a:focus', '核对订单记录'), shown(dialog, po)],
    verify: async () => { assert.equal(page.url(), recordAddress); },
  });
  await run({
    name: 'close-product-purchase-' + name, control: drawer.getByRole('button', { name: /^(关闭|Close)$/u }),
    visible: [shown(trigger + ':focus', po), hidden(dialog)],
    verify: async () => { assert.equal(page.url(), source); },
  });
}

async function stockJourney(journey: Journey) {
  const { page, run } = journey;
  const source = new URL('/products', journey.origin);
  source.searchParams.set('view', journey.useTouch ? 'showcase' : 'table');
  source.searchParams.set('q', barcode);
  await run({
    name: 'product-back-to-catalog', control: page.getByRole('link', { name: '返回产品档案', exact: true }),
    visible: [shown(productLink(channelProduct) + ':focus'), shown(catalog, '条码精确匹配')],
    verify: async () => {
      assert.equal(new URL(page.url()).searchParams.get('q'), barcode);
      assert.equal(await page.getByLabel('品名或条码', { exact: true }).inputValue(), barcode);
      assert.equal(new URL(page.url()).searchParams.get('view') ?? 'table', source.searchParams.get('view'));
    },
  });
  // The approved stock link lives on the base barcode.
  await page.getByLabel('品名或条码', { exact: true }).fill(name);
  await click(journey, page.getByRole('button', { name: '搜索', exact: true }));
  await click(journey, page.locator(productLink(baseProduct)));
  await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
  await run({
    name: 'product-stock', control: page.getByRole('tab', { name: '库存', exact: true }),
    visible: [shown('#stock', '共 1 行来源记录'), shown('#stock article dd', '320'), shown('#stock article dd', 'UI-DEMO-LOT')],
    required: [productApi + '/' + baseProduct + '/stock'],
    verify: async () => {
      const stock = page.locator('#stock');
      assert.equal(await stock.getByText('320', { exact: true }).count(), 1);
      assert.equal(await stock.getByText('UI-DEMO-STOCK', { exact: true }).count(), 1);
      await stock.getByRole('link', { name: '查看导入批次', exact: true }).waitFor();
    },
  });
}
