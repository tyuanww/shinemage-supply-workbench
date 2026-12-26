import { expect, it, vi } from 'vitest';
import { PersonalTodayResponseSchema } from '@sw/contracts';
import { BUYER, fixture } from './helpers/today-inboxes.js';

it('分页只回传显示批次的跟进和承诺，异常详情沿用关联批次，催单无明细', async () => {
  const scenario = await fixture();
  try {
    const { exec, get, handle, page, chase } = scenario;
    await exec(`
      INSERT INTO follow_ups (id, created_at, updated_at, order_line_id, batch_id, kind, text, created_by)
      SELECT kind || '-page-' || n, now(), now(), 'inbox-line-' || n, 'inbox-' || n, kind, kind, '${BUYER}'
      FROM unnest(ARRAY[1, 2, 6, 13]) AS n CROSS JOIN unnest(ARRAY['message', 'promise']) AS kind;
    `);
    const client = handle.db.$client;
    if (!('exec' in client)) throw new Error('按 PGlite 的回传行数验证');
    const transaction = client.transaction.bind(client);
    const historyRows: number[][] = [];
    vi.spyOn(client, 'transaction').mockImplementation((run) => transaction(async (tx) => {
      const query = vi.spyOn(tx, 'query');
      const response = await run(tx);
      const results = await Promise.all(query.mock.results.flatMap(({ value }, index) => {
        const statement = query.mock.calls[index]?.[0];
        return statement?.includes('from "follow_ups"') === true && statement.includes('"text"') ? [value] : [];
      }));
      historyRows.push(results.map((result) => result.rows.length));
      return response;
    }));

    const second = await page('inbox=today&reasons=shipped_not_received&page=2&pageSize=1');
    const exception = await page('reasons=exception_open&focusId=exception:inbox-foreign&pageSize=1');
    const personal = PersonalTodayResponseSchema.parse(await get('/api/v1/today/personal?pageSize=1'));
    expect((await chase('inbox=today')).map(({ id }) => id)).toContain('batch:inbox-13');
    for (const [result, id, number] of [
      [second, 'batch:inbox-2', 2],
      [exception, 'exception:inbox-foreign', 6],
      [personal, 'batch:inbox-1', 1],
    ] as const) {
      expect(result.items).toMatchObject([{
        id,
        batch: { latestFollowUp: { id: `message-page-${number}` }, latestPromise: { id: `promise-page-${number}` } },
      }]);
    }
    expect(historyRows).toEqual([[2], [2], [2], []]);
  } finally {
    await scenario.close();
  }
});

it('同页保留旧账待核，核实报发只计一次，作废记录不推迟发货日', async () => {
  const scenario = await fixture();
  try {
    await scenario.exec(`
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment, voided_at)
      values
        ('legacy', now(), now(), 'inbox-1', 5, '2099-01-10', 'manual', '${BUYER}', null, null),
        ('void', now(), now(), 'inbox-1', 8, '2099-01-11', 'manual', '${BUYER}', null, now()),
        ('report', now(), now(), 'inbox-13', 25, '2099-01-10', 'manual', '${BUYER}',
          '{"kind":"reported","unit":"件","evidence":"工厂报发"}', null),
        ('verified', now(), now(), 'inbox-13', 24.75, '2099-01-08', 'manual', '${BUYER}',
          '{"kind":"verified","reportId":"report","unit":"件","evidence":"复核单","reviewReason":null}', null);
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      values
        ('legacy', now(), now(), 'inbox-1', 3, '2099-01-10', 'normal', 'manual', '${BUYER}', null),
        ('received', now(), now(), 'inbox-1', 7, '2099-01-09', 'normal', 'manual', '${BUYER}',
          '{"kind":"received","unit":"件","evidence":"收货单","disposition":"normal","reviewReason":null}');
    `);
    const { items } = await scenario.page('inbox=today&pageSize=50');
    expect(items.find(({ id }) => id === 'batch:inbox-1')?.batch).toMatchObject({
      shippedQty: 45, receivedQty: 10, lastShippedOn: '2099-01-10',
      fulfillment: { verifiedShippedQty: 40, verifiedReceivedQty: 7, receivedQty: null, unshippedQty: null, inTransitQty: null, reviewCount: 2 },
    });
    expect(items.find(({ id }) => id === 'batch:inbox-13')?.batch).toMatchObject({
      shippedQty: 24.75, lastShippedOn: '2099-01-08',
      fulfillment: { verifiedShippedQty: 24.75, verifiedReceivedQty: 0, unshippedQty: 75.25, inTransitQty: 24.75, reviewCount: 0 },
    });
  } finally {
    await scenario.close();
  }
});
