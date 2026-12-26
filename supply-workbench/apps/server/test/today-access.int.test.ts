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

it('取消和恢复分派时，今日只显示本人跨过一个完整业务日的待提交导入', async () => {
  const scenario = await fixture();
  try {
    await scenario.exec(`
      insert into import_batches (id, created_at, updated_at, file_id, template, file_meta, created_by, status, stats, decisions)
      select id, created_at, now(), id, 'po-master-v1', '{}', buyer, 'parsed', '{}', '{}'
      from (values
        ('mine', '2099-01-08T15:59:59Z'::timestamptz, '${BUYER}'),
        ('recent', '2099-01-08T16:00:00Z', '${BUYER}'),
        ('foreign', '2099-01-08T15:59:59Z', '${OTHER_BUYER}')
      ) as imports(id, created_at, buyer);
    `);
    const check = async (unassigned: number) => {
      const { items, paging } = await scenario.page('inbox=today&reasons=import_pending');
      expect(items.map(({ id }) => id)).toEqual(['import:mine']);
      expect(paging.inboxCounts?.unassigned).toBe(unassigned);
    };
    await check(1);
    await scenario.exec(`update order_lines set buyer_user_id = '${OTHER_BUYER}' where id = 'inbox-line-7'`);
    await check(0);
    await scenario.exec("update order_lines set buyer_user_id = null where id = 'inbox-line-7'");
    await check(1);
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

async function checkUnassigned({ page }: Scenario, expected: string[]) {
  const detail = await page('inbox=unassigned');
  expect(detail.items.map(({ id }) => id).sort()).toEqual(expected);
  for (const inbox of ['today', 'scheduled']) {
    const summary = await page('inbox=' + inbox);
    expect(summary.paging.inboxCounts?.unassigned).toBe(detail.paging.total);
    expect(summary).toEqual(await page('inbox=' + inbox + '&focusId=batch:missing'));
  }
  return detail;
}

it('未分派足量实收按送货单计数，同一行的在途批次、混合旧账和待核凭据独立判断', async () => {
  const scenario = await fixture();
  try {
    const { exec } = scenario;
    await exec(`
      update order_lines set buyer_user_id = null where id in ('inbox-line-4', 'inbox-line-5');
      update delivery_batches set status = 'received', planned_qty = 100.0001 where id in ('inbox-4', 'inbox-5');
      update delivery_batches set order_line_id = 'inbox-line-4', seq = 2 where id = 'inbox-7';
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
      select id, now(), now(), id, planned_qty, '2099-01-08', 'manual', '${BUYER}',
        '{"kind":"verified","unit":"件","evidence":"合成发货凭据","reviewReason":null}'::jsonb
      from delivery_batches where id in ('inbox-4', 'inbox-5');
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      select id, now(), now(), id, qty, '2099-01-09', 'normal', 'manual', created_by,
        '{"kind":"received","unit":"件","evidence":"合成收货凭据","disposition":"normal","reviewReason":null}'::jsonb
      from shipments where id in ('inbox-4', 'inbox-5');
      insert into delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, created_by)
      values ('note-4', now(), now(), 'inbox-4', 'returned', '2099-01-09', '${BUYER}');
    `);
    const missing = await checkUnassigned(scenario, ['batch:inbox-5', 'batch:inbox-7']);
    expect(missing.items.find(({ id }) => id === 'batch:inbox-5')?.reasons).toContain('note_missing');
    expect(missing.arrivalMemos.map(({ batchId }) => batchId)).toEqual(['inbox-7']);
    await exec(`
      insert into delivery_notes (id, created_at, updated_at, batch_id, status, verified_on, created_by)
      values ('note-5', now(), now(), 'inbox-5', 'verified', '2099-01-09', '${BUYER}');
    `);
    await checkUnassigned(scenario, ['batch:inbox-7']);
    await exec(`
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by)
      select 'old', now(), now(), batch_id, 1, received_on, category, source, created_by from receipts where id = 'inbox-5';
      update shipments set fulfillment = fulfillment || '{"evidence":"\u3000／"}'::jsonb where id = 'inbox-4';
    `);
    const review = await checkUnassigned(scenario, ['batch:inbox-4', 'batch:inbox-5', 'batch:inbox-7']);
    expect(review.items.filter(({ reasons }) => reasons.includes('fulfillment_review'))).toHaveLength(2);
    await exec("update receipts set voided_at = now() where id = 'old'");
    await checkUnassigned(scenario, ['batch:inbox-4', 'batch:inbox-7']);
  } finally {
    await scenario.close();
  }
});

it('分批收齐后按批次状态判断缺单，混入旧账只增加一次待核，作废后恢复', async () => {
  const scenario = await fixture();
  try {
    const { exec } = scenario;
    await exec(`
      update shipments set qty = 35 where id = 'ship-inbox-7';
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
      select 'split', now(), now(), batch_id, 65, shipped_on, source, created_by, fulfillment
      from shipments where id = 'ship-inbox-7';
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      select 'part-' || qty, now(), now(), 'inbox-7', qty, '2099-01-09', 'normal', 'manual', '${BUYER}',
        '{"kind":"received","unit":"件","evidence":"合成收货凭据","disposition":"normal","reviewReason":null}'::jsonb
      from (values (60), (40)) parts(qty);
    `);
    await checkUnassigned(scenario, []);
    await exec("update delivery_notes set voided_at = now() where batch_id = 'inbox-7'");
    for (const status of ['awaiting_date', 'confirmed', 'closed', 'cancelled', 'shipped', 'partially_received', 'received']) {
      await exec(`update delivery_batches set status = '${status}' where id = 'inbox-7'`);
      const shouldHaveNote = ['shipped', 'partially_received', 'received'].includes(status);
      const detail = await checkUnassigned(scenario, shouldHaveNote ? ['batch:inbox-7'] : []);
      if (shouldHaveNote) expect(detail.items[0]?.reasons).toEqual(['note_missing', 'unassigned']);
    }
    await exec(`
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by)
      select 'legacy-' || id, now(), now(), batch_id, qty, shipped_on, source, created_by
      from shipments where batch_id = 'inbox-7';
    `);
    const mixed = await checkUnassigned(scenario, ['batch:inbox-7']);
    expect(mixed.items[0]?.reasons).toEqual(expect.arrayContaining(['note_missing', 'fulfillment_review']));
    await exec(`
      update shipments set voided_at = now() where batch_id = 'inbox-7' and fulfillment is null;
      update delivery_notes set voided_at = null where batch_id = 'inbox-7';
    `);
    await checkUnassigned(scenario, []);
    await exec("update delivery_batches set status = 'shipped' where id = 'inbox-7'; update receipts set qty = 39.9999 where id = 'part-40'");
    const short = await checkUnassigned(scenario, ['batch:inbox-7']);
    expect(short.items[0]?.batch?.fulfillment?.inTransitQty).toBe(0.0001);
  } finally {
    await scenario.close();
  }
});

it('旧账收发只计一条待核，已核验收货和在途批次仍按明细判断', async () => {
  const scenario = await fixture();
  try {
    const { exec } = scenario;
    await exec(`
      update order_lines set buyer_user_id = null where id in ('inbox-line-4', 'inbox-line-5');
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by)
      values ('legacy', now(), now(), 'inbox-4', 100, '2099-01-08', 'manual', '${BUYER}');
      update shipments set qty = 50 where id = 'ship-inbox-7';
      insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
      select 'second-shipment', now(), now(), batch_id, qty, shipped_on, source, created_by, fulfillment
      from shipments where id = 'ship-inbox-7';
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      values ('partial', now(), now(), 'inbox-4', 40, '2099-01-09', 'normal', 'manual', '${BUYER}', null),
             ('rest', now(), now(), 'inbox-4', 60, '2099-01-10', 'normal', 'manual', '${BUYER}', null),
             ('verified', now(), now(), 'inbox-5', 40, '2099-01-09', 'normal', 'manual', '${BUYER}',
              '{"kind":"received","unit":"件","evidence":"合成收货凭据","disposition":"normal","reviewReason":null}');
      insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
      select 'second', now(), now(), batch_id, 60, '2099-01-10', category, source, created_by, fulfillment from receipts where id = 'verified';
    `);
    const detail = await checkUnassigned(scenario, ['batch:inbox-4', 'batch:inbox-7']);
    expect(detail.items.find(({ id }) => id === 'batch:inbox-4')?.reasons).toContain('fulfillment_review');
    expect(detail.arrivalMemos.map(({ batchId }) => batchId)).toEqual(['inbox-7']);
  } finally {
    await scenario.close();
  }
});

it('缺交期按较早的工厂需求日或供应商承诺日定级，首屏和焦点跳转一致', async () => {
  const scenario = await fixture();
  try {
    const { exec, page } = scenario;
    const soon = '2099-01-10';
    const later = '2099-03-01';
    for (const [factory, supplier, severity] of [[soon, later, 2], [later, soon, 2], [later, null, 1]] as const) {
      await exec(`update delivery_batches set date_factory_required = '${factory}',
        date_supplier_promised = ${supplier === null ? 'null' : `'${supplier}'`} where id = 'inbox-13'`);
      for (const focus of ['', '&focusId=batch:inbox-13']) {
        const { items } = await page('inbox=today&reasons=missing_date' + focus);
        expect(items.find(({ id }) => id === 'batch:inbox-13')?.severity).toBe(severity);
      }
    }
  } finally {
    await scenario.close();
  }
});
