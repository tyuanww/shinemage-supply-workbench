import { assert, expect, it, vi } from 'vitest';
import { PersonalTodayResponseSchema, TodayChaseResponseSchema } from '@sw/contracts';
import { loginAs } from './helpers/server.js';
import { BUYER, fixture, MIXED_REMINDER, OTHER_BUYER } from './helpers/today-inboxes.js';

const otherReminder = '2099-01-10T19:00:00.000Z';

const roles = [
  { role: 'buyer', canManage: false, canReview: false, pending: ['inbox-line-12'] },
  { role: 'reviewer', canManage: false, canReview: true, pending: [] },
  { role: 'manager', canManage: true, canReview: false, pending: ['inbox-line-12'] },
  { role: 'lead', canManage: true, canReview: false, pending: ['inbox-line-12'] },
  { role: 'admin', canManage: true, canReview: true, pending: ['inbox-line-12'] },
] as const;

type Scenario = Awaited<ReturnType<typeof fixture>>;

function checkGlobal(all: Awaited<ReturnType<Scenario['page']>>, { role, canManage, canReview, pending }: typeof roles[number]) {
  const foreign = all.items.find(({ id }) => id === 'batch:inbox-6');
  assert.isDefined(foreign, role);
  assert.isNotNull(foreign.batch, role);
  expect(foreign.batch.latestFollowUp?.id, role).toBe('follow-inbox-6');
  expect(foreign.batch.nextFollowUpAt, role).toBe(canManage ? otherReminder : undefined);
  expect(foreign.reasons.includes('follow_up_scheduled'), role).toBe(canManage);
  expect(all.items.some(({ subject }) => subject === 'review'), role).toBe(canReview);
  expect(all.pendingBatch?.map(({ orderLineId }) => orderLineId), role).toEqual(pending);
  if (canManage) expect(all.pendingBatch?.[0]?.action, role).toBe('detail');
}

it('通用全局待办、跨采购提醒、待建首批与审核按各自权限显示，个人入口和催单只认当前用户', async () => {
  const scenario = await fixture();
  try {
    const { app, page, get } = scenario;
    for (const expected of roles) {
      const { role, canReview } = expected;
      const cookie = await loginAs(app, role);
      checkGlobal(await page('scope=all&focusId=batch:inbox-6', cookie), expected);
      const inbox = await page('scope=all&inbox=today&focusId=batch:inbox-6', cookie);
      expect(inbox.paging.focusInbox, role).toBeUndefined();
      expect(inbox.paging.pendingCount, role).toBe(role === 'buyer' ? 1 : 0);
      expect(inbox.paging.unassignedReviewCount, role).toBe(canReview ? 1 : 0);
      expect(inbox.items.some(({ refs }) => refs.batchId === 'inbox-6'), role).toBe(false);
      const personal = PersonalTodayResponseSchema.parse(await get('/api/v1/today/personal?scope=all&focusId=batch:inbox-1', cookie));
      const chase = TodayChaseResponseSchema.parse(await get('/api/v1/today/chase?scope=all&itemId=batch:inbox-1', cookie));
      for (const list of [personal.items, chase]) {
        expect(list.map(({ id }) => id), role).toEqual(role === 'buyer' ? ['batch:inbox-1'] : []);
      }
    }
  } finally {
    await scenario.close();
  }
});

it('跨采购可见的待办和本人登记的异常都不从数据库取回他人的提醒', async () => {
  const scenario = await fixture();
  try {
    const { handle, page } = scenario;
    const client = handle.db.$client;
    if (!('exec' in client)) throw new Error('按 PGlite 的回传内容验证');
    const transaction = client.transaction.bind(client);
    const results: Promise<unknown>[] = [];
    vi.spyOn(client, 'transaction').mockImplementation((run) => transaction(async (tx) => {
      const query = vi.spyOn(tx, 'query');
      const value = await run(tx);
      results.push(...query.mock.results.map((result) => result.value));
      return value;
    }));
    for (const scope of ['all', 'mine']) {
      results.length = 0;
      const data = await page('page=1&scope=' + scope);
      expect(data.items.some(({ id }) => id === 'exception:inbox-foreign')).toBe(true);
      const rows = JSON.stringify(await Promise.all(results));
      expect(rows).toContain(MIXED_REMINDER);
      expect(rows.includes(otherReminder), scope).toBe(false);
    }
  } finally {
    await scenario.close();
  }
});

it('订单行归属集中或交错时，收件箱都保留本人登记的未分派和缺行异常，排除他人负责的异常', async () => {
  const scenario = await fixture();
  try {
    await scenario.exec(`
      insert into exceptions (id, created_at, updated_at, order_line_id, type, note, status, opened_by)
      values ('unassigned', now(), now(), 'inbox-line-7', 'quality', '未分派', 'open', '${BUYER}'),
             ('missing', now(), now(), 'missing-line', 'quality', '缺行', 'open', '${BUYER}');
    `);
    const ids = async () => (await scenario.page('inbox=today&reasons=exception_open')).items.map((item) => item.id).sort();
    const expected = ['exception:inbox-own', 'exception:missing', 'exception:unassigned'];
    expect(await ids()).toEqual(expected);
    await scenario.exec(`
      update order_lines set buyer_user_id = '${BUYER}' where id = 'inbox-line-6';
      update order_lines set buyer_user_id = '${OTHER_BUYER}' where id = 'inbox-line-9';
      update exceptions set order_line_id = 'inbox-line-9', batch_id = 'inbox-9' where id = 'inbox-foreign';
    `);
    expect(await ids()).toEqual(expected);
  } finally {
    await scenario.close();
  }
});

it('未分派摘要与完整收件箱在混合履约、异常引用及本人没有订单时返回相同结果', async () => {
  const scenario = await fixture();
  try {
    const { exec, page } = scenario;
    await exec(`
      update order_lines set buyer_user_id = null where id in ('inbox-line-3', 'inbox-line-4', 'inbox-line-5',
        'inbox-line-8', 'inbox-line-10', 'inbox-line-11', 'inbox-line-12', 'inbox-line-13', 'inbox-line-14');
      update delivery_batches set planned_unit = null where id = 'inbox-13';
      update delivery_batches set planned_qty = 0 where id = 'inbox-5';
      update order_lines set cancelled_at = now() where id = 'inbox-line-14';
      insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit,
        receiver_party_id, status, status_changed_at, origin)
      select 'second-' || id, now(), now(), order_line_id, 2, 50, '件', receiver_party_id, 'awaiting_date', now(), 'manual'
      from delivery_batches where id in ('inbox-3', 'inbox-13');
      insert into exceptions (id, created_at, updated_at, order_line_id, batch_id, type, note, status, opened_by)
      values ('summary', now(), now(), 'inbox-line-4', 'inbox-4', 'quality', '合成未分派异常', 'open', '${BUYER}');
    `);
    const compare = async (inbox: string) => {
      const query = 'inbox=' + inbox;
      const result = await page(query);
      expect(result).toEqual(await page(query + '&focusId=batch:missing'));
      expect(result.paging.inboxCounts?.unassigned).toBe((await page('inbox=unassigned')).paging.total);
      return result;
    };
    const today = await compare('today');
    const exception = today.items.find(({ id }) => id === 'exception:summary');
    expect(exception?.batch?.latestFollowUp?.id).toBe('follow-inbox-4');
    await compare('scheduled');
    expect((await page('inbox=today&focusId=batch:inbox-13')).paging.focusInbox).toBe('unassigned');
    await exec(`
      delete from exceptions;
      update order_lines set buyer_user_id = '${OTHER_BUYER}' where id <> 'inbox-line-13';
    `);
    const empty = await compare('today');
    expect(empty.paging.inboxCounts?.unassigned).toBe(2);
  } finally {
    await scenario.close();
  }
});
