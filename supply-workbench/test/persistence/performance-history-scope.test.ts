import { expect, it } from 'vitest';
import { localDate, noteReturnDays, weeklyOnTime } from '../../packages/domain/src/index.js';
import { createDb, followUpQueries, migrate, performanceQueries, type AppHandle } from '../../packages/persistence/src/index.js';

const at = '2026-11-02T00:00:00.000Z';
const today = localDate('2026-11-09');
const period = { from: localDate('2026-11-02'), to: localDate('2026-11-08') };

it('指标保留跨周的应到与回单，卡点只加载开放批次的活动履约记录', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seedHistory(handle);
    const queries = performanceQueries({ db: handle.db, clock: { today: () => today }, timeZone: 'Asia/Shanghai' });
    const metrics = await queries.load(period, 'metrics');
    expect(metrics.kpi.batches.map(({ id }) => id).sort()).toEqual(['open', 'previous-week']);
    expect(weeklyOnTime(metrics.kpi).find(({ weekStart }) => weekStart === '2026-10-12')?.rate).toMatchObject({ n: 1, value: 1 });
    expect(noteReturnDays(metrics.kpi)).toMatchObject({ n: 1, value: 6 });
    expect(metrics.followUps).toEqual(expect.arrayContaining([
      { buyerUserId: 'period-buyer', on: '2026-11-02' },
      { buyerUserId: 'historical-buyer', on: '2025-01-01' },
    ]));
    expect(metrics.followUps).toHaveLength(2);

    for (const timeZone of ['Asia/Shanghai', '+0800']) {
      const dateQueries = performanceQueries({ db: handle.db, clock: { today: () => today }, timeZone });
      const firstDay = await dateQueries.load({ from: period.from, to: period.from }, 'metrics');
      expect(firstDay.kpi.dateChanges.map(({ changedAt }) => changedAt).sort(), timeZone).toEqual([
        '2026-11-01T16:00:00.000Z',
        '2026-11-02T15:59:59.999Z',
      ]);
    }

    const buyers = await queries.load(period, 'buyers');
    expect(buyers.followUps).toEqual(metrics.followUps);
    expect(buyers.kpi.batches.map(({ id }) => id)).toEqual(['open']);
    expect(buyers.kpi.batches.flatMap((batch) => [...batch.receipts, ...batch.shipments])).toEqual([]);
    expect(buyers.kpi.dateChanges).toEqual([]);

    const suppliers = await queries.load(period, 'suppliers');
    expect(suppliers.followUps).toEqual([]);
    expect(suppliers.kpi.dateChanges).toEqual(metrics.kpi.dateChanges);
    expect(weeklyOnTime(suppliers.kpi)).toEqual(weeklyOnTime(metrics.kpi));
    expect(noteReturnDays(suppliers.kpi)).toEqual(noteReturnDays(metrics.kpi));

    await queries.withStuckSnapshot({}, async (snapshot) => {
      expect(snapshot.batches.map(({ batchId }) => batchId)).toEqual(['open']);
      expect(snapshot.batches[0]?.inTransit).toBe(true);
      const details = await snapshot.details(['open']);
      expect(details.get('open')?.fulfillment).toMatchObject({ receivedQty: 0, unshippedQty: 80, inTransitQty: 20 });
    });
  } finally {
    await handle.close();
  }
});

it('整单详情按批序返回各批次的完整履约记录，与逐批查看一致', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seedHistory(handle);
    const lines = followUpQueries({ db: handle.db, clock: { today: () => today, now: () => at }, timeZone: 'Asia/Shanghai' });
    const detail = await lines.getDetail('line-history');
    expect(detail.batches).toEqual([
      await lines.getBatch('old'),
      await lines.getBatch('previous-week'),
      await lines.getBatch('open'),
    ]);
  } finally {
    await handle.close();
  }
});

async function seedHistory(handle: AppHandle): Promise<void> {
  await handle.exec(`
    insert into purchase_orders (id, created_at, updated_at, po_format, related_po_raws, lane)
    values ('po-history', '${at}', '${at}', 'OTHER', '{}', 'finished');
    insert into order_lines (id, created_at, updated_at, purchase_order_id, lane, origin, missing_in_latest_import, stage, stage_changed_at)
    values ('line-history', '${at}', '${at}', 'po-history', 'finished', 'manual', false, 'awaiting_shipment', '${at}');
    insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id, status, status_changed_at, origin, first_confirmed_date)
    values ('old', '${at}', '${at}', 'line-history', 1, 100, '件', 'warehouse', 'received', '${at}', 'manual', '2024-01-01'),
      ('previous-week', '${at}', '${at}', 'line-history', 2, 100, '件', 'warehouse', 'received', '${at}', 'manual', '2026-10-12'),
      ('open', '${at}', '${at}', 'line-history', 3, 100, '件', 'warehouse', 'shipped', '${at}', 'manual', '2026-11-02');
    insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, voided_at)
    values ('old-receipt', '${at}', '${at}', 'old', 100, '2024-01-01', 'finished', 'workbench', 'buyer', null),
      ('previous-receipt', '${at}', '${at}', 'previous-week', 100, '2026-10-11', 'finished', 'workbench', 'buyer', null),
      ('voided-receipt', '${at}', '${at}', 'open', 70, '2026-11-02', 'finished', 'workbench', 'buyer', '${at}');
    insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
    values ('earlier-shipment', '${at}', '${at}', 'open', 20, '2026-10-29', 'manual', 'buyer', '{"kind":"verified","unit":"件","evidence":"合成交运单","reviewReason":null}');
    insert into delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, created_by)
    values ('note-open', '${at}', '${at}', 'open', 'returned', '2026-11-04', 'buyer');
    insert into batch_date_changes (id, batch_id, field, old_value, new_value, changed_by, changed_at)
    values ('previous-day', 'open', 'dateBuyerConfirmed', '2026-11-02', '2026-11-03', 'buyer', '2026-11-01T15:59:59.999Z'),
      ('first-in-period', 'open', 'dateBuyerConfirmed', '2026-11-03', '2026-11-04', 'buyer', '2026-11-01T16:00:00.000Z'),
      ('last-in-period', 'open', 'dateBuyerConfirmed', '2026-11-04', '2026-11-05', 'buyer', '2026-11-02T15:59:59.999Z'),
      ('next-day', 'open', 'dateBuyerConfirmed', '2026-11-05', '2026-11-06', 'buyer', '2026-11-02T16:00:00.000Z'),
      ('initial-set', 'open', 'dateBuyerConfirmed', null, '2026-11-02', 'buyer', '2026-11-01T16:30:00.000Z');
    insert into follow_ups (id, created_at, updated_at, order_line_id, kind, text, created_by)
    values ('history-old', '2025-01-01T00:00:00.000Z', '${at}', 'line-history', 'note', '历史跟进', 'historical-buyer'),
      ('history-new', '2025-02-01T00:00:00.000Z', '${at}', 'line-history', 'note', '历史跟进', 'historical-buyer'),
      ('inside-business-period', '2026-11-01T16:00:00.000Z', '${at}', 'line-history', 'note', '业务周跟进', 'period-buyer');
  `);
}
