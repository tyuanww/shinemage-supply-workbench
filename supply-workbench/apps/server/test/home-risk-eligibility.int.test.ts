import { DeliveryRiskPageSchema, OrderLineRowSchema, listResponseSchema } from '@sw/contracts';
import { schema, type AppHandle } from '@sw/persistence';
import { expect, it } from 'vitest';
import { at, seedLines } from './helpers/line-export-fixtures.js';
import { loginAs } from './helpers/server.js';
import { open } from './helpers/today.js';

const cases = [
  { id: 'line-a', batchId: 'due-a', confirmed: '2099-01-09', required: null },
  { id: 'line-b', batchId: 'due-b', confirmed: '2099-01-10', required: null },
  { id: 'line-c', batchId: 'due-c', confirmed: '2099-01-20', required: '2099-01-11' },
];

it('旧订单列表的下一到货仍只有原来的字段', async () => {
  const { app, handle, close } = await open();
  try {
    await prepareRiskRows(handle);
    const cookie = await loginAs(app, 'manager');
    const result = await app.inject({ url: '/api/v1/lines?lineIds=line-a&includeDeliveryRequirements=true', headers: { cookie } });
    expect(result.statusCode).toBe(200);
    const row = listResponseSchema(OrderLineRowSchema).parse(result.json()).items[0];
    expect(row?.nextDue).toEqual({ batchId: 'due-a', dateBuyerConfirmed: '2099-01-09', overdueDays: 1, dateFactoryRequired: null });
  } finally {
    await close();
  }
});

it('首页显式请求的资格按服务端业务日匹配实际风险批次', async () => {
  const { app, handle, close } = await open();
  try {
    await prepareRiskRows(handle);
    const cookie = await loginAs(app, 'manager');
    const headers = { cookie };
    const param = 'lineIds=line-a&lineIds=line-b&lineIds=line-c&lineIds=line-m&includeRiskInboxEligibility=true';
    const lines = await app.inject({ url: '/api/v1/lines?' + param, headers });
    const risks = await app.inject({ url: '/api/v1/today/risk', headers });
    expect(lines.statusCode).toBe(200);
    expect(risks.statusCode).toBe(200);
    const rows = listResponseSchema(OrderLineRowSchema).parse(lines.json()).items;
    const actual = DeliveryRiskPageSchema.parse(risks.json());
    expect(actual.asOf).toBe('2099-01-10');
    expect(actual.items.map(({ batchId }) => batchId)).toEqual(['due-a', 'due-c']);
    const eligible = rows.flatMap(({ nextDue }) => nextDue?.riskInboxEligible === true ? [nextDue.batchId] : []);
    expect(eligible.sort()).toEqual(['due-a', 'due-c']);
    for (const lineId of ['line-b', 'line-m']) {
      expect(rows.find(({ id }) => id === lineId)?.nextDue?.riskInboxEligible).toBe(false);
    }
  } finally {
    await close();
  }
});

async function prepareRiskRows({ db, exec }: AppHandle): Promise<void> {
  await seedLines(db);
  await db.insert(schema.deliveryBatches).values(cases.map(({ id, batchId, confirmed, required }) => ({
    id: batchId, orderLineId: id, seq: 1, plannedQty: '8', plannedUnit: '盒', receiverPartyId: 'recv-a',
    dateBuyerConfirmed: confirmed, dateFactoryRequired: required, status: 'confirmed', statusChangedAt: at,
    createdAt: at, updatedAt: at, origin: 'manual',
  })));
  await exec(`update order_lines as line
    set stage = 'awaiting_shipment', next_due_batch_id = batch.id, next_due_date = batch.date_buyer_confirmed
    from delivery_batches as batch
    where batch.order_line_id = line.id and batch.id in ('due-a', 'due-b', 'due-c')`);
}
