import assert from 'node:assert/strict';
import type { Locator, Page } from '../node_modules/.pnpm/node_modules/playwright/index.js';

const po = 'UX-BATCH-PROCESSING';
const firstConfirmation = '2025-02-04';
const revisedConfirmation = '2025-02-06';
const reason = '合成验收：加工排期调整';
const shipmentEvidence = '合成验收：第二批交运凭据';
const receiptEvidence = '合成验收：第二批首笔签收';

export async function checkBatchProcessing({ buyer, manager, origin, buyerId, warehouse, supplier }: {
  readonly buyer: Page;
  readonly manager: Page;
  readonly origin: URL;
  readonly buyerId: string;
  readonly warehouse: string;
  readonly supplier: string;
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
  const detail = new URL('/lines/' + line.id, origin);
  detail.searchParams.set('focusBatch', second);
  await buyer.goto(detail.href);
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
  await showFact(dateChange, '改期前', firstConfirmation);
  await showFact(dateChange, '改期后', revisedConfirmation);

  await record({ page: buyer, target: secondBatch, action: '登记发货', qty: 400, label: '交运依据', evidence: shipmentEvidence });
  await showFact(secondBatch, '在途待收', '400 件');
  await record({ page: buyer, target: secondBatch, action: '登记收货', qty: 100, label: '收货及归批依据', evidence: receiptEvidence });
  await showFact(secondBatch, '实收', '100 件');
  await showFact(secondBatch, '在途待收', '300 件');
  await secondBatch.getByText(shipmentEvidence, { exact: true }).waitFor();
  await secondBatch.getByText(receiptEvidence, { exact: true }).waitFor();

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
  assert.equal(await managerBatch.getByRole('button', { name: '登记收货', exact: true }).count(), 0);
  await record({ page: buyer, target: secondBatch, action: '登记收货', qty: 300, label: '收货及归批依据', evidence: '合成验收：第二批剩余签收' });
  await showFact(secondBatch, '在途待收', '0 件');
  await showFact(secondBatch, '实收', '400 件');
  await manager.goto(dashboard.href);
  await manager.getByRole('region', { name: '卡点明细', exact: true }).getByText('快照日期', { exact: false }).waitFor();
  assert.equal(await openStuck.count(), 0, '收齐后从开放逾期批次退出');
  return { po, firstReceived: 600, secondPlanned: 400, firstConfirmation, revisedConfirmation,
    reasonAndActor: true, secondShipped: 400, partialReceipt: { received: 100, inTransit: 300 },
    secondReceived: 400, dashboardClosed: true, receiptEvidence: true, managerReadOnly: true };
}

function batch(page: Page, number: number) {
  const region = page.getByRole('region', { name: '批次', exact: true });
  return region.getByRole('listitem').filter({ has: page.getByRole('heading', { name: `第 ${number} 批`, exact: true }) });
}

async function showFact(target: Locator, label: string, value: string) {
  const fact = target.locator('dl > div').filter({ has: target.page().getByText(label, { exact: true }) });
  await fact.getByText(value, { exact: true }).waitFor();
}

async function record({ page, target, action, qty, label, evidence }: {
  readonly page: Page;
  readonly target: Locator;
  readonly action: '登记发货' | '登记收货';
  readonly qty: number;
  readonly label: string;
  readonly evidence: string;
}) {
  await target.getByRole('button', { name: action, exact: true }).press('Enter');
  const dialog = page.getByRole('dialog', { name: action, exact: true });
  await dialog.getByRole('spinbutton', { name: '数量', exact: true }).fill(String(qty));
  await dialog.getByLabel(label, { exact: true }).fill(evidence);
  await dialog.getByRole('button', { name: action, exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
}
