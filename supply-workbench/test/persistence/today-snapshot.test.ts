import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { composeToday } from '../../apps/server/src/composition/today.js';
import { entityId } from '../../packages/domain/src/index.js';
import { createDb, migrate, seed, type AppDatabase, type AppHandle } from '../../packages/persistence/src/index.js';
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

function todayApi(db: AppDatabase) {
  return composeToday({ db, clock: new FixedClock('2099-01-10T04:00:00.000Z'), timeZone: 'Asia/Shanghai' });
}

async function withConcurrentToday(check: (scenario: { reader: AppHandle; writer: AppHandle; key: string }) => Promise<void>) {
  if (!url) throw new Error('需要 SW_PG_URL');
  const writer = await createDb({ driver: 'pg', url });
  const reader = await createDb({ driver: 'pg', url });
  const key = randomUUID();
  try {
    await migrate(writer);
    await writer.exec(fixture(key));
    await check({ reader, writer, key });
  } finally {
    try {
      await writer.exec(`
        delete from shipments where batch_id = '${key}'; delete from follow_ups where batch_id = '${key}';
        delete from delivery_batches where id = '${key}'; delete from order_lines where id = '${key}';
        delete from purchase_orders where id = '${key}'`);
    } finally {
      await Promise.all([reader.close(), writer.close()]);
    }
  }
}

it.skipIf(!url)('读取今日提醒后并发撤销，个人页计数和跟进正文在下一请求一起更新', () => withConcurrentToday(async ({ reader, writer, key }) => {
  const { getToday } = todayApi(reader.db);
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
}));

it.skipIf(!url)('读取角标期间并发发齐，下一次读取才移除逾期紧急项', () => withConcurrentToday(async ({ reader, writer, key }) => {
  const { getToday } = todayApi(reader.db);
  const actor = aUser({ id: entityId(key) });
  const before = await todayApi(writer.db).getToday.badge(actor);
  const changed = commitAfterFirstSelect(reader.db, {
    table: 'delivery_batches',
    write: () => writer.exec(`
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
      values ('${key}', now(), now(), '${key}', 10, '2099-01-10', 'manual', '${key}',
        '{"kind":"verified","unit":"件","evidence":"合成发货凭据","reviewReason":null}'::jsonb)`),
  });
  const during = await getToday.badge(actor);
  expect(changed()).toBe(true);
  expect(during).toEqual(before);
  if (before.urgent === null) throw new Error('合成待办不应被截断');
  expect(await getToday.badge(actor)).toEqual({ scope: 'mine', urgent: before.urgent - 1 });
}));

it('未分派计数和明细对超出业务日范围的日期都报错', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    const key = randomUUID();
    await handle.exec(Array.from({ length: 501 }, (_, i) => fixture('valid-' + i)).join(';'));
    await handle.exec(fixture(key));
    await handle.exec('update order_lines set buyer_user_id = null; analyze order_lines; analyze delivery_batches');
    const { getToday } = todayApi(handle.db);
    const expectInvalidDate = async () => {
      for (const inbox of ['unassigned', 'today'] as const) {
        await expect(getToday.page({
          scope: 'mine', inbox, page: { number: 1, size: 10 }, sort: { kind: 'urgency' },
        }, aUser())).rejects.toThrow('不是合法业务日');
      }
    };
    await handle.exec(`update delivery_batches set first_confirmed_date = 'infinity' where id = '${key}'`);
    await expectInvalidDate();
    await handle.exec(`update delivery_batches set date_buyer_confirmed = 'infinity' where id = '${key}'`);
    await expect(getToday.badge(aUser())).rejects.toThrow('不是合法业务日');
    await handle.exec(`
      update delivery_batches set first_confirmed_date = null, date_buyer_confirmed = '2099-01-01' where id = '${key}';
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
    const { getToday } = todayApi(handle.db);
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

it('大批未分派订单收齐后仍核对部分发货与缺单，改派后同步移出个人角标', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle.exec);
    await handle.exec(Array.from({ length: 510 }, (_, i) => fixture('bulk-' + i)).join(';'));
    await handle.exec(`
      update order_lines set buyer_user_id = null;
      update settings set delivery_note_alert_days = 2 where id = 'default';
      update delivery_batches set status = 'received';
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, fulfillment, source, created_by)
      select id, now(), now(), id, 10, '2099-01-02',
        '{"kind":"verified","unit":"件","reviewReason":null,"evidence":"发货单"}', 'manual', 'buyer' from delivery_batches;
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      select id, now(), now(), id, 10, '2099-01-03', 'normal', 'manual', 'buyer',
        '{"kind":"received","unit":"件","reviewReason":null,"evidence":"收货单","disposition":"normal"}' from delivery_batches;
      insert into delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, created_by)
      select id, now(), now(), id, 'returned', '2099-01-03', 'buyer' from delivery_batches;
    `);
    const { getToday } = todayApi(handle.db);
    const actor = aUser();
    const check = async (urgent: number) => {
      const list = await getToday({ scope: 'mine' }, actor);
      expect(list.truncated).toBe(false);
      expect(list.items.filter((item) => item.severity >= 2)).toHaveLength(urgent);
      expect(await getToday.badge(actor)).toEqual({ scope: 'mine', urgent });
    };
    await check(0);
    await handle.exec('analyze order_lines; analyze delivery_batches; analyze shipments; analyze receipts; analyze delivery_notes');
    await check(0);
    await handle.exec(`
      update delivery_notes set voided_at = now() where batch_id = 'bulk-509';
      update delivery_batches set status = 'shipped' where id = 'bulk-508';
      update shipments set qty = 4 where batch_id = 'bulk-508';
      update receipts set qty = 4 where batch_id = 'bulk-508';
    `);
    await check(2);
    await handle.exec("update order_lines set buyer_user_id = 'other' where id = 'bulk-509'");
    await check(1);
  } finally {
    await handle.close();
  }
});
