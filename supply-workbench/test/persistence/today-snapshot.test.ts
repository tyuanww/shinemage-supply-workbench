import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { composeToday } from '../../apps/server/src/composition/today.js';
import { entityId } from '../../packages/domain/src/index.js';
import { createDb, migrate } from '../../packages/persistence/src/index.js';
import { aUser, FixedClock } from '../../packages/testkit/src/index.js';
import { commitAfterFirstSelect } from './read-interleave.js';

const url = process.env.SW_PG_URL;
const nextAt = '2099-01-11T03:00:00.000Z';

function fixture(key: string) {
  return `
    insert into purchase_orders(id, created_at, updated_at, po_format, related_po_raws, lane)
      values ('${key}', now(), now(), 'NONE', '{}', 'finished');
    insert into order_lines(id, created_at, updated_at, purchase_order_id, buyer_user_id, lane, name_raw, origin,
      missing_in_latest_import, stage, stage_changed_at)
      values ('${key}', now(), now(), '${key}', '${key}', 'finished', '合成样品', 'manual', false, 'awaiting_shipment', now());
    insert into delivery_batches(id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id,
      date_buyer_confirmed, first_confirmed_date, status, status_changed_at, origin)
      values ('${key}', now(), now(), '${key}', 1, 10, '件', '仓库', '2099-01-01', '2099-01-01', 'confirmed', now(), 'manual');
    insert into follow_ups(id, created_at, updated_at, order_line_id, batch_id, kind, text, reminder, created_by)
      values ('${key}', '2099-01-05', now(), '${key}', '${key}', 'message', '约定跟进', '{"nextAt":"${nextAt}"}', '${key}')`;
}

it.skipIf(!url)('读取今日提醒后并发撤销，个人页计数和跟进正文在下一请求一起更新', async () => {
  if (!url) throw new Error('需要 SW_PG_URL');
  const writer = await createDb({ driver: 'pg', url });
  const reader = await createDb({ driver: 'pg', url });
  const key = randomUUID();
  try {
    await migrate(writer);
    await writer.exec(fixture(key));
    const { getToday } = composeToday({ db: reader.db, clock: new FixedClock('2099-01-10T04:00:00.000Z'), timeZone: 'Asia/Shanghai' });
    const actor = aUser({ id: entityId(key) });
    const read = () => getToday.personal({ scope: 'all', page: 1, pageSize: 1 }, actor);
    const changed = commitAfterFirstSelect(reader.db, {
      table: 'follow_ups',
      write: () => writer.exec(`
        insert into follow_ups(id, created_at, updated_at, order_line_id, batch_id, kind, text, reminder, created_by)
        values ('new-${key}', '2099-01-09', now(), '${key}', '${key}', 'message', '已撤销', '{"nextAt":null}', '${key}'),
               ('promise-${key}', '2099-01-09', now(), '${key}', '${key}', 'promise', '新承诺', null, '${key}')`),
    });
    const before = await read();
    expect(changed()).toBe(true);
    expect(before.counts).toEqual({ pending: 0, scheduled: 1 });
    expect(before.items[0]?.batch).toMatchObject({ nextFollowUpAt: nextAt, latestFollowUp: { text: '约定跟进' } });
    expect(before.items[0]?.batch).not.toHaveProperty('latestPromise');
    const after = await read();
    expect(after.counts).toEqual({ pending: 1, scheduled: 0 });
    expect(after.items[0]?.batch).toMatchObject({ latestFollowUp: { text: '已撤销' }, latestPromise: { text: '新承诺' } });
    expect(after.items[0]?.batch).not.toHaveProperty('nextFollowUpAt');
  } finally {
    try {
      await writer.exec(`
        delete from follow_ups where batch_id = '${key}'; delete from delivery_batches where id = '${key}';
        delete from order_lines where id = '${key}'; delete from purchase_orders where id = '${key}'`);
    } finally {
      await Promise.all([reader.close(), writer.close()]);
    }
  }
});

it('未分派计数和明细对超出业务日范围的日期都报错', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    const key = randomUUID();
    await handle.exec(fixture(key));
    await handle.exec(`update order_lines set buyer_user_id = null where id = '${key}'`);
    const { getToday } = composeToday({ db: handle.db, clock: new FixedClock('2099-01-10T04:00:00.000Z'), timeZone: 'Asia/Shanghai' });
    const expectInvalidDate = async () => {
      for (const inbox of ['unassigned', 'today'] as const) {
        await expect(getToday.page({
          scope: 'mine', inbox, page: { number: 1, size: 10 }, sort: { kind: 'urgency' },
        }, aUser())).rejects.toThrow('不是合法业务日');
      }
    };
    await handle.exec(`update delivery_batches set first_confirmed_date = 'infinity' where id = '${key}'`);
    await expectInvalidDate();
    await handle.exec(`
      update delivery_batches set first_confirmed_date = null where id = '${key}';
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by)
      values ('${key}', now(), now(), '${key}', 10, '10000-01-01', 'manual', '${key}');
    `);
    await expectInvalidDate();
    await handle.exec(`
      update shipments set voided_at = now() where id = '${key}';
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by)
      values ('${key}', now(), now(), '${key}', 10, '-infinity', 'normal', 'manual', '${key}');
    `);
    await expectInvalidDate();
  } finally {
    await handle.close();
  }
});

it('归属和凭据统计过期时，跨过探测上限仍按实际归属与核验记录计数', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await handle.exec(Array.from({ length: 257 }, (_, i) => fixture('legacy-' + i)).join(';'));
    await handle.exec(`
      update order_lines set buyer_user_id = null;
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by)
      select id, now(), now(), id, 10, '2099-01-02', 'manual', 'buyer' from delivery_batches;
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by)
      select id, now(), now(), id, 10, '2099-01-03', 'normal', 'manual', 'buyer' from delivery_batches;
      analyze order_lines; analyze shipments; analyze receipts;
    `);
    const { getToday } = composeToday({ db: handle.db, clock: new FixedClock('2099-01-10T04:00:00.000Z'), timeZone: 'Asia/Shanghai' });
    const count = async () => (await getToday.page({
      scope: 'mine', inbox: 'today', page: { number: 1, size: 10 }, sort: { kind: 'urgency' },
    }, aUser())).paging.inboxCounts?.unassigned;
    expect(await count()).toBe(257);
    await handle.exec(`
      update shipments set fulfillment = '{"kind":"verified","unit":"件","reviewReason":null,"evidence":"发货单"}' where id = 'legacy-0';
      update receipts set fulfillment = '{"kind":"received","unit":"件","reviewReason":null,"evidence":"收货单","disposition":"normal"}'
        where id = 'legacy-0';
    `);
    expect(await count()).toBe(256);
    await handle.exec("update order_lines set buyer_user_id = 'other' where id = 'legacy-1'");
    expect(await count()).toBe(255);
  } finally {
    await handle.close();
  }
});
