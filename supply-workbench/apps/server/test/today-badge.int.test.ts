import { expect, it } from 'vitest';
import { TodayResponseSchema } from '@sw/contracts';
import { loginAs } from './helpers/server.js';
import { fixture, OTHER_BUYER } from './helpers/today-inboxes.js';

const path = '/api/v1/today/badge';

it('今日角标要求登录和今日读取权限，范围与筛选由服务端决定', async () => {
  const { app, exec, buyer, close } = await fixture();
  try {
    const anonymous = await app.inject({ url: path });
    expect(anonymous.statusCode).toBe(401);
    expect(anonymous.json()).toMatchObject({ error: { code: 'UNAUTHENTICATED' } });

    await exec("insert into users (id, created_at, updated_at, name, roles, active) values ('badge-user-none', now(), now(), '无角色', '{}', true)");
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/dev/login', payload: { userId: 'badge-user-none', accessCode: 'dev-code' } });
    expect(login.statusCode).toBe(200);
    const cookie = login.cookies[0];
    if (cookie === undefined) throw new Error('登录没有返回会话');
    const forbidden = await app.inject({ url: path, cookies: { [cookie.name]: cookie.value } });
    expect(forbidden.statusCode).toBe(403);
    expect(forbidden.json()).toMatchObject({ error: { code: 'FORBIDDEN' } });

    for (const query of ['scope=all', 'reasons=overdue']) {
      const rejected = await app.inject({ url: `${path}?${query}`, headers: { cookie: buyer } });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    }
  } finally {
    await close();
  }
});

it('今日角标只返回实际范围和未筛选紧急数，沿用今日事项的规则与可见性', async () => {
  const { app, exec, get, close } = await fixture();
  try {
    await exec("update follow_ups set reminder = '{\"nextAt\":\"2099-01-10T03:00:00.000Z\"}' where id = 'follow-inbox-4'");
    const roles = [
      ['buyer', 'mine'], ['reviewer', 'mine'], ['manager', 'all'], ['lead', 'all'], ['admin', 'all'],
    ] as const;
    for (const [role, scope] of roles) {
      const cookie = await loginAs(app, role);
      const legacy = TodayResponseSchema.parse(await get(`/api/v1/today?scope=${scope}`, cookie));
      const urgent = legacy.items.filter(({ severity }) => severity >= 2);
      expect(legacy.truncated).toBe(false);
      expect(await get(path, cookie), role).toEqual({ scope, urgent: urgent.length });
      if (role === 'buyer') {
        expect(urgent).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: 'batch:inbox-1', severity: 3 }),
          expect.objectContaining({ id: 'batch:inbox-4', severity: 2, reasons: ['follow_up_due', 'unshipped'] }),
          expect.objectContaining({ id: 'exception:inbox-own', severity: 2 }),
        ]));
        expect(urgent.some(({ id }) => id === 'batch:inbox-13')).toBe(true);
        expect(legacy.items).toContainEqual(expect.objectContaining({ id: 'batch:inbox-5', severity: 1 }));
        expect(legacy.items.some(({ id }) => id === 'batch:inbox-6')).toBe(false);
        const global = TodayResponseSchema.parse(await get('/api/v1/today?scope=all', cookie));
        expect(global.items).toContainEqual(expect.objectContaining({ id: 'batch:inbox-6', severity: 2 }));
        expect(global.items.find(({ id }) => id === 'batch:inbox-6')?.batch?.nextFollowUpAt).toBeUndefined();
      }
    }
  } finally {
    await close();
  }
});

it('未分派的已收批次仍计逾期缺单，未分派的跟进提醒只计入全范围', async () => {
  const { app, exec, get, close } = await fixture();
  try {
    const manager = await loginAs(app, 'manager');
    await exec(`
      update settings set delivery_note_alert_days = 2 where id = 'default';
      update order_lines set buyer_user_id = null where id = 'inbox-line-5';
      update delivery_batches set status = 'received' where id = 'inbox-7';
      update shipments set shipped_on = '2099-01-04' where batch_id = 'inbox-7';
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      select 'received-7', now(), now(), batch_id, qty, '2099-01-05', 'normal', source, created_by,
        '{"kind":"received","unit":"件","evidence":"合成收货凭据","disposition":"normal","reviewReason":null}'::jsonb
      from shipments where batch_id = 'inbox-7';
    `);
    const mine = TodayResponseSchema.parse(await get('/api/v1/today?scope=mine'));
    const all = TodayResponseSchema.parse(await get('/api/v1/today?scope=all', manager));
    const urgent = (list: typeof mine) => list.items.filter(({ severity }) => severity >= 2).length;
    await exec(`
      update delivery_notes set voided_at = now() where batch_id = 'inbox-7';
      insert into follow_ups (id, created_at, updated_at, order_line_id, batch_id, kind, text, reminder, created_by)
      select 'reminder-5', now(), now(), 'inbox-line-5', 'inbox-5', kind, text,
        '{"nextAt":"2099-01-08T00:00:00.000Z"}', created_by from follow_ups where id = 'follow-inbox-4';
    `);
    expect(await get(path)).toEqual({ scope: 'mine', urgent: urgent(mine) + 1 });
    expect(await get(path, manager)).toEqual({ scope: 'all', urgent: urgent(all) + 2 });
  } finally {
    await close();
  }
});

it('同一订单行分批按批次计数，改派后只保留本人登记的异常', async () => {
  const { app, exec, get, close } = await fixture();
  try {
    const manager = await loginAs(app, 'manager');
    const count = async (scope: 'mine' | 'all', cookie?: string) => {
      const list = TodayResponseSchema.parse(await get('/api/v1/today?scope=' + scope, cookie));
      const urgent = list.items.filter((item) => item.severity >= 2).length;
      expect(await get(path, cookie)).toEqual({ scope, urgent });
      return urgent;
    };
    const mine = await count('mine');
    const all = await count('all', manager);
    await exec(`
      update order_lines set qty_ordered = 110, purchase_order_id = 'missing-po' where id = 'inbox-line-1';
      insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit,
        receiver_party_id, date_buyer_confirmed, first_confirmed_date, status, status_changed_at, origin)
      select 'second-batch', now(), now(), order_line_id, 2, 10, planned_unit, receiver_party_id,
        date_buyer_confirmed, first_confirmed_date, 'confirmed', now(), 'manual'
      from delivery_batches where id = 'inbox-1';
    `);
    expect(await count('mine')).toBe(mine + 1);
    await exec(`update order_lines set buyer_user_id = '${OTHER_BUYER}' where id = 'inbox-line-1'`);
    expect(await count('mine')).toBe(mine - 1);
    expect(await count('all', manager)).toBe(all + 1);
    await exec("update order_lines set buyer_user_id = null where id = 'inbox-line-1'");
    expect(await count('mine')).toBe(mine + 1);
  } finally {
    await close();
  }
});
