import { BatchViewSchema, DeliveryRiskPageSchema } from '@sw/contracts';
import { expect, it } from 'vitest';
import { loginAs } from './helpers/server.js';
import { createLine, open, RECEIVER } from './helpers/today.js';

const BUYER = '0199f0a0-0000-7000-8000-000000000002';
const PEER = '0199f0a0-0000-7000-8000-000000000003';
const riskPath = '/api/v1/today/risk';

it('交期风险按开放批次筛选，普通采购只读本人的风险', async () => {
  const context = await open();
  try {
    const { app } = context;
    const admin = await loginAs(app, 'admin');
    const buyer = await loginAs(app, 'buyer');
    const manager = await loginAs(app, 'manager');
    const firstBuyerLine = await createLine({ app, cookie: admin, buyerUserId: BUYER });
    const secondBuyerLine = await createLine({ app, cookie: admin, buyerUserId: PEER });
    const mine = await createRiskBatch({ app, cookie: admin, lineId: firstBuyerLine });
    const peer = await createRiskBatch({ app, cookie: admin, lineId: secondBuyerLine });
    expect((await app.inject({ url: riskPath })).statusCode).toBe(401);
    expect((await app.inject({ url: riskPath + '?store=unknown', headers: { cookie: manager } })).statusCode).toBe(400);

    const buyerRisk = await app.inject({ url: riskPath + '?store=all', headers: { cookie: buyer } });
    expect(buyerRisk.statusCode).toBe(200);
    const minePage = DeliveryRiskPageSchema.parse(buyerRisk.json());
    expect(minePage.items.map(({ batchId }) => batchId)).toEqual([mine]);

    const managerRisk = await app.inject({ url: riskPath + '?reason=late&store=unassigned', headers: { cookie: manager } });
    expect(managerRisk.statusCode).toBe(200);
    const managerPage = DeliveryRiskPageSchema.parse(managerRisk.json());
    expect(managerPage.items.map(({ batchId }) => batchId)).toEqual(expect.arrayContaining([mine, peer]));
    expect(managerPage.items.find(({ batchId }) => batchId === mine)?.reasons).toEqual(['overdue', 'late']);

    const otherStore = await app.inject({ url: riskPath + '?store=dafuyan', headers: { cookie: manager } });
    expect(otherStore.statusCode).toBe(200);
    expect(DeliveryRiskPageSchema.parse(otherStore.json()).items).toEqual([]);
  } finally {
    await context.close();
  }
});

async function createRiskBatch({ app, cookie, lineId }: {
  readonly app: Awaited<ReturnType<typeof open>>['app']; readonly cookie: string; readonly lineId: string;
}) {
  const response = await app.inject({
    method: 'POST', url: `/api/v1/lines/${lineId}/batches`, headers: { cookie },
    payload: { plannedQty: 10, receiverPartyId: RECEIVER, dateBuyerConfirmed: '2099-01-05', dateFactoryRequired: '2099-01-02' },
  });
  expect(response.statusCode).toBe(200);
  return BatchViewSchema.parse(response.json()).id;
}
