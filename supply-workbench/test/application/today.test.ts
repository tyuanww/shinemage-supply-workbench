import { expect, it, vi } from 'vitest';
import {batchFulfillment, localDate, entityId} from '../../packages/domain/src/index.js';
import { makeGetToday } from '../../packages/application/src/today/index.js';
import type { TodoBatchView } from '../../packages/application/src/today/views.js';
import { aUser, createMemory, FixedClock } from '../../packages/testkit/src/index.js';
import { catalog, lineView, readModel, source, timeZone, today } from './today-fixtures.js';

function batchView(patch: Partial<TodoBatchView> = {}): TodoBatchView {
  return {
    id: 'b1',
    seq: 1,
    plannedQty: 10,
    status: 'confirmed',
    noteStatus: 'returned',
    dateBuyerConfirmed: localDate('2026-10-10'),
    firstConfirmedDate: localDate('2026-10-10'),
    dateFactoryRequired: null,
    dateSupplierPromised: null,
    shippedQty: 4,
    receivedQty: 0,
    lastShippedOn: localDate('2026-10-09'),
    ...patch,
  };
}

it('scope=mine 包含未分配', async () => {
  const memory = createMemory();
  const getToday = makeGetToday({ timeZone, today: readModel(), settings: memory.stores.settings, clock: new FixedClock('2026-10-12T00:00:00.000Z') });
  const mine = await getToday({ scope: 'mine' }, aUser({ id: entityId('buyer-1'), roles: ['buyer'] }));
  expect(mine.items.map((item) => item.id).sort()).toEqual(['batch:b1', 'batch:free']);
  expect(mine.asOf).toBe(today);
});

it('个人工作台在分页前只数本人逾期未发，提醒跨业务日且到点回到待跟进', async () => {
  const memory = createMemory();
  const clock = new FixedClock('2026-10-12T00:00:00.000Z', timeZone);
  const nextFollowUpAt = '2026-10-12T16:00:00.000Z';
  const facts = source().fulfillment;
  const sources = [source(), source({ id: 'later', nextFollowUpAt }), source({ id: 'second' }),
    source({ id: 'free', ownerUserId: null }), source({ id: 'other', ownerUserId: 'buyer-2' }),
    source({ id: 'today', dateBuyerConfirmed: today, overdueDays: 0 }), source({ id: 'closed', status: 'closed' }),
    source({ id: 'unknown', fulfillment: { ...facts, unshippedQty: null } }), source({ id: 'fulfilled', fulfillment: { ...facts, unshippedQty: 0 } })];
  const getToday = makeGetToday({ timeZone, clock, settings: memory.stores.settings,
    today: readModel({ catalog: catalog({ sources, lines: [lineView()], batches: [batchView(), batchView({ id: 'later' })] }) }) });
  const buyer = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  const first = await getToday.personal({ scope: 'pending', page: 1, pageSize: 1 }, buyer);
  expect(first).toMatchObject({ counts: { pending: 2, scheduled: 1 }, total: 2, page: 1, asOf: today });
  expect(first.items.map((item) => item.id)).toEqual(['batch:b1']);
  const next = await getToday.personal({ scope: 'pending', page: 1, pageSize: 1, focusId: 'batch:second' }, buyer);
  expect(next.page).toBe(2);
  expect(next.items.map((item) => item.id)).toEqual(['batch:second']);
  const calendar = await getToday.personal({ scope: 'scheduled', page: 1, pageSize: 1, calendar: localDate('2026-10-13') }, buyer);
  expect(calendar).toMatchObject({ counts: first.counts, total: 1, calendar: { days: [{ date: '2026-10-13', count: 1 }] } });
  expect(calendar.items).toMatchObject([{ id: 'batch:later', batch: { nextFollowUpAt } }]);
  clock.set(nextFollowUpAt);
  const due = await getToday.personal({ scope: 'pending', page: 1, pageSize: 1, calendar: 'today', focusId: 'batch:later' }, buyer);
  expect(due).toMatchObject({ counts: { pending: 3, scheduled: 0 }, total: 3, calendar: { date: '2026-10-13', days: [{ date: '2026-10-13', count: 3 }] } });
  expect(due.items).toMatchObject([{ id: 'batch:later', batch: { nextFollowUpAt }, reasons: ['overdue', 'follow_up_due', 'unshipped'] }]);
});

it('同日和未定日期的到货备忘按订单行、批次稳定排列，不随取数顺序变化', async () => {
  const fulfillment = batchFulfillment({
    batch: { plannedQty: 10, plannedUnit: '件' },
    shipments: [{ id: 'ship', qty: 4, fulfillment: { kind: 'verified', evidence: '交运单', unit: '件', reviewReason: null } }],
    receipts: [],
  });
  const sources = [
    source({ id: 'b4', fulfillment, dateBuyerConfirmed: null }),
    source({ id: 'b0', fulfillment, orderLineId: 'line-2' }),
    source({ id: 'b2', fulfillment }), source({ id: 'b1', fulfillment }),
    source({ id: 'b3', fulfillment, dateBuyerConfirmed: null }),
  ];
  const lines = [lineView(), lineView({ id: 'line-2' })];
  const actor = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  for (const order of [sources, [...sources].reverse()]) {
    const getToday = makeGetToday({
      timeZone, clock: new FixedClock('2026-10-12T00:00:00.000Z'), settings: createMemory().stores.settings,
      today: readModel({ catalog: catalog({ sources: order, lines }) }),
    });
    const result = await getToday({ scope: 'mine' }, actor);
    expect(result.arrivalMemos.map(({ batchId }) => batchId)).toEqual(['b1', 'b2', 'b0', 'b3', 'b4']);
  }
});

it('review_pending 只给审核人', async () => {
  const memory = createMemory();
  const getToday = makeGetToday({ timeZone, today: readModel({ catalog: catalog({ sources: [] }) }), settings: memory.stores.settings, clock: new FixedClock('2026-10-12T00:00:00.000Z') });
  const reviewer = await getToday({ scope: 'all' }, aUser({ roles: ['reviewer'] }));
  const buyer = await getToday({ scope: 'all' }, aUser({ roles: ['buyer'] }));
  expect(reviewer.items.map((item) => item.id)).toEqual(['review']);
  expect(reviewer.items[0]).toMatchObject({ line: null, batch: null });
  expect(buyer.items).toEqual([]);
});

it('UTC 前一天 16:30 时，asOf 已经是上海的今天', async () => {
  const memory = createMemory();
  const clock = new FixedClock('2026-10-11T16:30:00.000Z', 'Asia/Shanghai');
  const getToday = makeGetToday({ timeZone, today: readModel({ catalog: catalog({ sources: [] }), reviewCounts: { aliases: 0, codes: 0, links: 0, multiName: 0 } }), settings: memory.stores.settings, clock });
  const result = await getToday({ scope: 'all' }, aUser({ roles: ['buyer'] }));
  expect(clock.now().slice(0, 10)).toBe('2026-10-11');
  expect(result.asOf).toBe('2026-10-12');
});

it('目录里有订单行时，待办带出品名和表单要用的批次', async () => {
  const memory = createMemory();
  const getToday = makeGetToday({
    timeZone,
    today: readModel({
      catalog: catalog({
        sources: [source()],
        lines: [lineView({ nameRaw: '面膜' })],
        batches: [batchView()],
      }),
    }),
    settings: memory.stores.settings,
    clock: new FixedClock('2026-10-12T00:00:00.000Z'),
  });
  const result = await getToday({ scope: 'mine' }, aUser({ id: entityId('buyer-1'), roles: ['buyer'] }));
  const item = result.items.find((row) => row.refs.batchId === 'b1');
  expect(item?.line?.nameRaw).toBe('面膜');
  expect(item?.line?.id).toBe('line-1');
  expect(item?.line?.lane).toBe('finished');
  expect(item?.batch).toMatchObject({
    id: 'b1',
    plannedQty: 10,
    shippedQty: 4,
    receivedQty: 0,
    dateBuyerConfirmed: localDate('2026-10-10'),
    lastShippedOn: localDate('2026-10-09'),
  });
});

it('订单行不在目录里时，getToday 仍返回，line 是 null', async () => {
  const memory = createMemory();
  const getToday = makeGetToday({
    timeZone,
    today: readModel({
      catalog: catalog({
        sources: [source({ orderLineId: 'missing-line' })],
        lines: [],
        batches: [batchView()],
      }),
    }),
    settings: memory.stores.settings,
    clock: new FixedClock('2026-10-12T00:00:00.000Z'),
  });
  const result = await getToday({ scope: 'mine' }, aUser({ id: entityId('buyer-1'), roles: ['buyer'] }));
  expect(result.items).toHaveLength(1);
  expect(result.items[0]?.line).toBeNull();
  expect(result.items[0]?.batch?.id).toBe('b1');
});

it('异常可以指向未列入来源、但仍在批次目录里的批次', async () => {
  const memory = createMemory();
  const getToday = makeGetToday({
    timeZone,
    today: readModel({
      catalog: catalog({
        sources: [],
        lines: [lineView({ nameRaw: '面膜' })],
        batches: [batchView({ id: 'closed-1', status: 'closed' })],
        exceptions: [{ id: 'ex-1', orderLineId: 'line-1', batchId: 'closed-1', type: 'delay', note: '晚了', openedBy: 'buyer-1' }],
      }),
      loadFollowUps: async (ids) => new Map(ids.filter((id) => id === 'closed-1').map((id) => [id, {
        latestFollowUp: { id: 'closed-history', text: '合成跟进', createdAt: '2026-10-11T16:30:00.000Z' },
      }])),
    }),
    settings: memory.stores.settings,
    clock: new FixedClock('2026-10-12T00:00:00.000Z'),
  });
  const result = await getToday({ scope: 'mine' }, aUser({ id: entityId('buyer-1'), roles: ['buyer'] }));
  const item = result.items.find((row) => row.subject === 'exception');
  expect(item?.line?.nameRaw).toBe('面膜');
  expect(item?.batch).toMatchObject({ id: 'closed-1', status: 'closed', latestFollowUp: { id: 'closed-history' } });
});

it('缺少今日读取权限的调用方在读取设置和快照前被拒绝', async () => {
  const actor = aUser({ roles: [] });
  const memory = createMemory();
  const settings = vi.spyOn(memory.stores.settings, 'get');
  const model = readModel();
  const snapshot = vi.spyOn(model, 'withSnapshot');
  const badgeInput = vi.spyOn(model, 'loadBadgeInput');
  const get = makeGetToday({ timeZone, today: model, settings: memory.stores.settings, clock: new FixedClock('2026-10-12T00:00:00.000Z') });
  const forbidden = { code: 'FORBIDDEN', details: { action: 'today.read' } };
  await expect(get({ scope: 'all' }, actor)).rejects.toMatchObject(forbidden);
  await expect(get.badge(actor)).rejects.toMatchObject(forbidden);
  await expect(get.page({ scope: 'mine', inbox: 'today', page: { number: 1, size: 10 }, sort: { kind: 'urgency' } }, actor)).rejects.toMatchObject(forbidden);
  await expect(get.personal({ scope: 'all', page: 1, pageSize: 10 }, actor)).rejects.toMatchObject(forbidden);
  await expect(get.chase({ sort: { kind: 'urgency' } }, actor)).rejects.toMatchObject(forbidden);
  await expect(get.chase({ sort: { kind: 'urgency' }, inbox: 'scheduled' }, actor)).rejects.toMatchObject(forbidden);
  expect(settings).not.toHaveBeenCalled();
  expect(snapshot).not.toHaveBeenCalled();
  expect(badgeInput).not.toHaveBeenCalled();
});

it('多角色账号按看板读取权限决定是否计入其他采购的紧急待办', async () => {
  const get = makeGetToday({
    timeZone,
    clock: new FixedClock('2026-10-12T00:00:00.000Z'),
    settings: createMemory().stores.settings,
    today: readModel({ catalog: catalog({ sources: [source({ ownerUserId: 'buyer-2' })] }) }),
  });
  const id = entityId('buyer-1');
  await expect(get.badge(aUser({ id, roles: ['reviewer', 'buyer'] }))).resolves.toEqual({ scope: 'mine', urgent: 0 });
  await expect(get.badge(aUser({ id, roles: ['buyer', 'manager'] }))).resolves.toEqual({ scope: 'all', urgent: 1 });
});

it('今日角标在跟进历史读取失败时仍能按待办计数', async () => {
  const error = new Error('合成跟进历史读取失败');
  const get = makeGetToday({
    timeZone,
    clock: new FixedClock('2026-10-12T00:00:00.000Z'),
    settings: createMemory().stores.settings,
    today: readModel({ loadFollowUps: () => Promise.reject(error) }),
  });
  const buyer = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  await expect(get.badge(buyer)).resolves.toEqual({ scope: 'mine', urgent: 2 });
  await expect(get({ scope: 'mine' }, buyer)).rejects.toThrow(error);
});

it('今日角标在完整目录读取失败时仍能按待办计数', async () => {
  const error = new Error('合成完整目录读取失败');
  const model = readModel();
  vi.spyOn(model, 'withSnapshot').mockRejectedValue(error);
  const get = makeGetToday({
    timeZone, today: model, settings: createMemory().stores.settings,
    clock: new FixedClock('2026-10-12T00:00:00.000Z'),
  });
  const buyer = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  await expect(get.badge(buyer)).resolves.toEqual({ scope: 'mine', urgent: 2 });
  await expect(get({ scope: 'mine' }, buyer)).rejects.toThrow(error);
});

it('按原因及单位筛选后，列表、原因和提醒各自保留对应范围的计数', async () => {
  const memory = createMemory();
  const buyer = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  const sources = [
    source({ id: 'due', nextFollowUpAt: '2026-10-11T22:00:00.000Z' }),
    source({ id: 'later', nextFollowUpAt: '2026-10-12T16:00:00.000Z' }),
    source({ id: 'case', nextFollowUpAt: '2026-10-13T16:00:00.000Z', fulfillment: { ...source().fulfillment, unit: '箱' } }),
  ];
  const get = makeGetToday({
    timeZone, clock: new FixedClock('2026-10-12T00:00:00.000Z', timeZone), settings: memory.stores.settings,
    today: readModel({ catalog: catalog({ sources }) }),
  });
  const result = await get.page({
    scope: 'mine', page: { number: 1, size: 1 }, sort: { kind: 'bulk', unit: '件' }, reasons: ['follow_up_scheduled'],
  }, buyer);
  expect(result.counts).toMatchObject({ follow_up_due: 0, follow_up_scheduled: 1 });
  expect(result.paging.reasonCounts).toMatchObject({ follow_up_due: 1, follow_up_scheduled: 1 });
  expect(result.paging.followUpCounts).toEqual({ due: 1, scheduled: 2 });
  expect(result.items).toMatchObject([{ id: 'batch:later', reminderTarget: { kind: 'supplier' } }]);
});
