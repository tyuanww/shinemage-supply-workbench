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
