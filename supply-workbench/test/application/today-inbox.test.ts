import { expect, it } from 'vitest';
import { batchFulfillment, entityId, localDate } from '../../packages/domain/src/index.js';
import { makeGetToday } from '../../packages/application/src/today/index.js';
import { aUser, createMemory, FixedClock } from '../../packages/testkit/src/index.js';
import { catalog, lineView, readModel, source, timeZone, today } from './today-fixtures.js';

it('已约日历按提醒时间分页，并按日期、单位和原因分别计数', async () => {
  const facts = source().fulfillment;
  const selectedDay = localDate('2026-10-13');
  const sources = [
    source({ id: 'due', nextFollowUpAt: '2026-10-11T22:00:00.000Z' }),
    source({ id: 'later', nextFollowUpAt: '2026-10-12T17:00:00.000Z' }),
    source({ id: 'first', nextFollowUpAt: '2026-10-12T16:00:00.000Z', fulfillment: { ...facts, unshippedQty: 2 } }),
    source({ id: 'no-overdue', nextFollowUpAt: '2026-10-12T18:00:00.000Z', dateBuyerConfirmed: localDate('2026-12-20'), overdueDays: 0 }),
    source({ id: 'case', nextFollowUpAt: '2026-10-12T19:00:00.000Z', fulfillment: { ...facts, unit: '箱' } }),
    source({ id: 'tomorrow', nextFollowUpAt: '2026-10-13T16:00:00.000Z' }),
  ];
  const buyer = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  const get = makeGetToday({
    timeZone, clock: new FixedClock('2026-10-12T00:00:00.000Z', timeZone), settings: createMemory().stores.settings,
    today: readModel({ catalog: catalog({ sources }) }),
  });
  const query = {
    scope: 'mine', inbox: 'scheduled', page: { number: 1, size: 1 }, calendar: selectedDay,
    sort: { kind: 'bulk', unit: '件' }, reasons: ['overdue'],
  } as const;
  const first = await get.page(query, buyer);
  const focused = await get.page({ ...query, focusId: 'batch:later' }, buyer);
  expect(first.items.map(({ id }) => id)).toEqual(['batch:first']);
  expect(focused.items.map(({ id }) => id)).toEqual(['batch:later']);
  expect(focused.paging).toMatchObject({
    page: 2, total: 2, units: ['件', '箱'], focusInbox: 'scheduled', focusDay: selectedDay,
    reasonCounts: { overdue: 2, follow_up_scheduled: 3 }, followUpCounts: { due: 1, scheduled: 5 },
    calendar: { date: selectedDay, days: [{ date: selectedDay, count: 2 }, { date: '2026-10-14', count: 1 }] },
  });
  expect(focused.counts).toMatchObject({ overdue: 2, follow_up_scheduled: 2 });
  expect(focused.counts).toEqual(first.counts);
  expect(focused.paging.reasonCounts).toEqual(first.paging.reasonCounts);
  expect(focused.paging.followUpCounts).toEqual(first.paging.followUpCounts);
});

it('全部未发保留合并核收的批次，并能从已约回到仅未发的批次', async () => {
  const future = localDate('2026-12-20');
  const fulfillment = batchFulfillment({
    batch: { plannedQty: 10, plannedUnit: '件' },
    shipments: [{ id: 'ship', qty: 4, fulfillment: { kind: 'verified', evidence: '交运单', unit: '件', reviewReason: null } }],
    receipts: [],
  });
  const buyer = aUser({ id: entityId('buyer-1'), roles: ['buyer'] });
  const get = makeGetToday({
    timeZone, clock: new FixedClock('2026-10-12T00:00:00.000Z', timeZone), settings: createMemory().stores.settings,
    today: readModel({ catalog: catalog({
      sources: [source({ id: 'partial', fulfillment }), source({ id: 'future', dateBuyerConfirmed: future, overdueDays: 0 }),
        source({ id: 'scheduled', nextFollowUpAt: '2026-10-12T16:00:00.000Z' }), source({ id: 'unassigned', ownerUserId: null })],
      lines: [lineView()], parties: [{ id: 'supplier', displayName: '合成工厂' }],
    }) }),
  });
  const query = { scope: 'mine', page: { number: 1, size: 1 }, sort: { kind: 'urgency' } } as const;
  const scheduled = await get.page({ ...query, inbox: 'scheduled', focusId: 'batch:future' }, buyer);
  expect(scheduled.paging).toMatchObject({ focusInbox: 'today', focusDay: today, focusWork: 'all_unshipped' });
  const due = await get.page({ ...query, inbox: 'today' }, buyer);
  expect(due.paging.total).toBe(1);
  expect(due.items.map(({ id }) => id)).toEqual(['batch:partial']);
  const allUnshipped = { ...query, inbox: 'today', work: 'all_unshipped' } as const;
  const first = await get.page(allUnshipped, buyer);
  expect(first.items).toMatchObject([{ id: 'batch:partial', reasons: ['overdue', 'unshipped', 'shipped_not_received'] }]);
  expect(first.arrivalMemos.map(({ batchId }) => batchId)).toEqual(['partial']);
  const next = await get.page({ ...allUnshipped, focusId: 'batch:future' }, buyer);
  expect(next.paging).toMatchObject({ page: 2, total: 2, focusWork: 'all_unshipped' });
  expect(next.items).toMatchObject([{ id: 'batch:future', reasons: ['unshipped'] }]);
  expect(next.arrivalMemos).toEqual([]);
  const { inbox, work, sort } = allUnshipped;
  const chase = await get.chase({ inbox, work, sort, calendar: 'today', reasons: ['shipped_not_received'] }, buyer);
  expect(chase.map(({ id }) => id)).toEqual(['batch:partial']);
});
