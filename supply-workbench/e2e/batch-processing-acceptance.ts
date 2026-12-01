import assert from 'node:assert/strict';
import { join } from 'node:path';
import { URLSearchParams } from 'node:url';
import type { Locator, Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

const po = 'UX-BATCH-PROCESSING';
const store = 'unassigned';
const risk = 'late';
const firstConfirmation = '2025-02-04';
const revisedConfirmation = '2025-02-06';
const reason = '合成验收：加工排期调整';
const shipmentEvidence = '合成验收：第二批交运凭据';
const receiptEvidence = '合成验收：第二批首笔签收';

export async function checkBatchProcessing({ buyer, manager, origin, buyerId, warehouse, supplier, out, input }: {
  readonly buyer: Page;
  readonly manager: Page;
  readonly origin: URL;
  readonly buyerId: string;
  readonly warehouse: string;
  readonly supplier: string;
  readonly out: string;
  readonly input: 'desktop' | 'mobile';
}) {
  const create = async (path: string, data: Record<string, unknown>) => {
    const response = await buyer.request.post(new URL(path, origin).href, { data });
    assert.ok(response.ok(), `创建批次验收样本 ${path} HTTP ${response.status()} ${(await response.text()).slice(0, 300)}`);
    return response.json();
  };
  const { line } = await create('/api/v1/lines', {
    poRaw: po, lane: 'material', nameRaw: '合成批次履约包材', qtyOrdered: 1000, unit: '件',
    receiverPartyId: warehouse, buyerUserId: buyerId, supplierPartyId: supplier,
  });
  const lineApi = '/api/v1/lines/' + line.id;
  const common = { receiverPartyId: warehouse, dateBuyerConfirmed: firstConfirmation, dateFactoryRequired: '2025-02-03' };
  const { id: first } = await create(lineApi + '/batches', { ...common, plannedQty: 600 });
  await create('/api/v1/batches/' + first + '/shipments', {
    qty: 600, shippedOn: '2025-02-01', fulfillment: { kind: 'verified', unit: '件', evidence: '合成验收：第一批交运' },
  });
  await create('/api/v1/batches/' + first + '/receipts', {
    qty: 600, receivedOn: '2025-02-02', category: 'packaging',
    fulfillment: { kind: 'received', unit: '件', disposition: 'normal', evidence: '合成验收：第一批收齐' },
  });
  const { id: second } = await create(lineApi + '/batches', { ...common, plannedQty: 400 });
  const pendingPo = 'UX-BATCH-QUANTITY-REVIEW';
  const { line: pendingLine } = await create('/api/v1/lines', {
    poRaw: pendingPo, lane: 'material', nameRaw: '合成待核包材', qtyOrdered: 50,
    receiverPartyId: warehouse, buyerUserId: buyerId, supplierPartyId: supplier,
  });
  await create('/api/v1/lines/' + pendingLine.id + '/batches', { ...common, plannedQty: 50 });
  const detail = new URL('/lines/' + line.id, origin);
  detail.searchParams.set('focusBatch', second);
  detail.searchParams.set('store', store);
  const filters = { store, reason: risk };
  const inbox = new URL('/today?' + new URLSearchParams({ view: 'risk', ...filters }), origin);
  const riskReads: string[] = [];
  buyer.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/v1/today/risk') riskReads.push(url.search);
  });
  await buyer.goto(inbox.href);
  const queue = buyer.getByRole('region', { name: '交期风险待处理', exact: true });
  const riskRow = queue.getByRole('row').filter({ hasText: po });
  const riskLink = riskRow.getByRole('link', { name: po + ' · 第 2 批', exact: true });
  await riskRow.getByText('未发 400 件', { exact: true }).waitFor();
  await riskRow.getByText('确认到货晚于需求', { exact: true }).waitFor();
  assert.equal(await riskRow.count(), 1, '已收齐的第一批不进入待处理');
  const pendingRow = queue.getByRole('row').filter({ hasText: pendingPo });
  for (const quantity of ['未发 待核', '在途待收 待核', '实收 待核']) {
    await pendingRow.getByText(quantity, { exact: true }).waitFor();
  }
  assert.equal(await queue.getByRole('combobox', { name: '风险店铺' }).inputValue(), store);
  assert.equal(await queue.getByRole('combobox', { name: '交期风险原因' }).inputValue(), risk);
  await activate(riskLink, input);
  await buyer.waitForURL((url) => url.pathname === detail.pathname
    && url.searchParams.get('focusBatch') === second && url.searchParams.get('store') === store);
  const firstBatch = batch(buyer, 1);
  const secondBatch = batch(buyer, 2);
  await secondBatch.and(buyer.locator(':focus')).waitFor();
  await showFact(firstBatch, '实收', '600 件');
  await showFact(secondBatch, '未发', '400 件');

  const confirmedDate = secondBatch.getByRole('textbox', { name: '确认日', exact: true });
  const saveDate = secondBatch.getByRole('button', { name: '保存确认日', exact: true });
  await confirmedDate.fill(revisedConfirmation);
  assert.equal(await saveDate.isEnabled(), false, '已有确认日时改期需要填写原因');
  await secondBatch.getByRole('textbox', { name: '确认日原因', exact: true }).fill(reason);
  await saveDate.click();
  await showFact(secondBatch, '采购确认到货日', revisedConfirmation);
  await showFact(secondBatch, '首次采购确认到货日', firstConfirmation);
  const response = await buyer.request.get(new URL(lineApi, origin).href);
  assert.ok(response.ok(), `读取订单详情 HTTP ${response.status()}`);
  const { batches: persistedBatches } = await response.json();
  const change = persistedBatches.find((item: { id: string }) => item.id === second)?.dateChanges[0];
  assert.deepEqual({ oldValue: change?.oldValue, newValue: change?.newValue, reason: change?.reason, changedBy: change?.changedBy },
    { oldValue: firstConfirmation, newValue: revisedConfirmation, reason, changedBy: buyerId });
  const timeline = buyer.getByRole('region', { name: '订单行时间线', exact: true });
  const dateChange = timeline.getByRole('listitem').filter({ has: buyer.getByText('改期', { exact: true }) });
  await dateChange.waitFor();
  assert.equal(await dateChange.getByText(reason, { exact: true }).isVisible(), true, '采购能从改期记录核对保存的原因');
  await dateChange.getByText('第 2 批', { exact: true }).waitFor();
  await dateChange.getByText('采购甲', { exact: true }).waitFor();
  await showFact(dateChange, '改期前', firstConfirmation);
  await showFact(dateChange, '改期后', revisedConfirmation);
  await dateChange.screenshot({ path: join(out, `batch-processing-date-${input}.png`) });

  await record({ page: buyer, target: secondBatch, action: '登记发货', qty: 400, label: '交运依据', evidence: shipmentEvidence, input });
  await showFact(secondBatch, '在途待收', '400 件');
  await record({ page: buyer, target: secondBatch, action: '登记收货', qty: 100, label: '收货及归批依据', evidence: receiptEvidence, input });
  await showFact(secondBatch, '实收', '100 件');
  await showFact(secondBatch, '在途待收', '300 件');
  await secondBatch.getByText(shipmentEvidence, { exact: true }).waitFor();
  await secondBatch.getByText(receiptEvidence, { exact: true }).waitFor();

  const backToQueue = buyer.getByRole('link', { name: '返回交期风险待处理', exact: true });
  await activate(backToQueue, input);
  await buyer.waitForURL(inbox.href);
  await riskLink.and(buyer.locator(':focus')).waitFor();
  await riskRow.getByText('未发 0 件', { exact: true }).waitFor();
  await riskRow.getByText('确认到货日 ' + revisedConfirmation, { exact: true }).waitFor();
  await riskRow.screenshot({ path: join(out, `batch-processing-queue-${input}.png`) });
  assert.equal(await riskRow.getByText('实收 100 件', { exact: true }).isVisible(), true,
    '待处理清单能核对同批 100 件实收');
  assert.equal(await riskRow.getByText('在途待收 300 件', { exact: true }).isVisible(), true,
    '待处理清单能核对同批 300 件在途');
  await activate(riskLink, input);
  await secondBatch.and(buyer.locator(':focus')).waitFor();

  const dashboard = new URL('/dashboard?lane=material&card=overdue', origin);
  await manager.goto(dashboard.href);
  const openStuck = manager.getByRole('button', { name: `查看卡点明细 ${po} 第 2 批`, exact: true });
  await openStuck.press('Enter');
  const stuck = manager.getByRole('dialog', { name: '卡点批次明细' });
  const shown = await stuck.innerText();
  assert.match(shown, /实收[^0-9]*100\s*件/u);
  assert.match(shown, /在途[^0-9]*300\s*件/u);
  await manager.keyboard.press('Escape');
  await stuck.waitFor({ state: 'hidden' });
  await openStuck.and(manager.locator(':focus')).waitFor();

  await manager.goto(detail.href);
  const managerBatch = batch(manager, 2);
  await managerBatch.getByText(receiptEvidence, { exact: true }).waitFor();
  await managerBatch.getByText(shipmentEvidence, { exact: true }).waitFor();
  await showFact(managerBatch, '实收', '100 件');
  await showFact(managerBatch, '在途待收', '300 件');
  const managerChange = manager.getByRole('region', { name: '订单行时间线', exact: true })
    .getByRole('listitem').filter({ has: manager.getByText('改期', { exact: true }) });
  await managerChange.getByText('第 2 批', { exact: true }).waitFor();
  await managerChange.getByText('采购甲', { exact: true }).waitFor();
  await managerChange.getByText(reason, { exact: true }).waitFor();
  assert.equal(await managerBatch.getByRole('button', { name: /^(?:登记(?:发货|收货)|保存确认日)$/u }).count(), 0,
    '管理查看保留凭据与数量，写操作不可用');
  await record({ page: buyer, target: secondBatch, action: '登记收货', qty: 300, label: '收货及归批依据', evidence: '合成验收：第二批剩余签收', input });
  await showFact(secondBatch, '在途待收', '0 件');
  await showFact(secondBatch, '实收', '400 件');
  await activate(backToQueue, input);
  await buyer.waitForURL(inbox.href);
  await queue.and(buyer.locator(':focus')).waitFor();
  assert.equal(await riskRow.count(), 0, '同一批收齐后从风险清单退出');
  const expectedRead = '?' + new URLSearchParams(filters);
  assert.deepEqual(riskReads, [expectedRead, expectedRead, expectedRead],
    '每次打开或返回待处理清单只读取一次同一筛选');
  await queue.screenshot({ path: join(out, `batch-processing-closed-${input}.png`) });
  await manager.goto(dashboard.href);
  await manager.getByRole('region', { name: '卡点明细', exact: true }).getByText('快照日期', { exact: false }).waitFor();
  assert.equal(await openStuck.count(), 0, '收齐后从开放逾期批次退出');
  return { po, input, firstReceived: 600, secondPlanned: 400, firstConfirmation, revisedConfirmation,
    reasonAndActor: true, secondShipped: 400, partialReceipt: { received: 100, inTransit: 300 },
    secondReceived: 400, dashboardClosed: true, receiptEvidence: true, managerReadOnly: true,
    queue: { store, reason: risk, firstBatchExcluded: true, pendingQuantity: true, returnFocus: true,
      partialReceipt: { received: 100, inTransit: 300 }, closed: true, fallbackFocus: true, reads: riskReads.length } };
}

function batch(page: Page, number: number) {
  const region = page.getByRole('region', { name: '批次', exact: true });
  return region.getByRole('listitem').filter({ has: page.getByRole('heading', { name: `第 ${number} 批`, exact: true }) });
}

async function showFact(target: Locator, label: string, value: string) {
  const fact = target.locator('dl > div').filter({ has: target.page().getByText(label, { exact: true }) });
  await fact.getByText(value, { exact: true }).waitFor();
}

async function activate(target: Locator, input: 'desktop' | 'mobile') {
  if (input === 'mobile') await target.tap();
  else await target.press('Enter');
}

async function record({ page, target, action, qty, label, evidence, input }: {
  readonly page: Page;
  readonly target: Locator;
  readonly action: '登记发货' | '登记收货';
  readonly qty: number;
  readonly label: string;
  readonly evidence: string;
  readonly input: 'desktop' | 'mobile';
}) {
  await activate(target.getByRole('button', { name: action, exact: true }), input);
  const dialog = page.getByRole('dialog', { name: action, exact: true });
  await dialog.getByRole('spinbutton', { name: '数量', exact: true }).fill(String(qty));
  await dialog.getByLabel(label, { exact: true }).fill(evidence);
  await dialog.getByRole('button', { name: action, exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}
