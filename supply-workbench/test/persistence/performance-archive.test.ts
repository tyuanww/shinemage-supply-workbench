import { expect, it } from 'vitest';
import { makeGetBuyerLoad, makeGetSupplierPerformance } from '../../packages/application/src/performance/index.js';
import { assembleWeeklyReport } from '../../packages/application/src/reporting/policies/assemble-weekly-report.js';
import { localDate } from '../../packages/domain/src/index.js';
import { createDb, migrate, performanceQueries, type AppHandle } from '../../packages/persistence/src/index.js';
import { aUser } from '../../packages/testkit/src/index.js';

const week = { from: localDate('2026-11-02'), to: localDate('2026-11-08') };
const actor = aUser({ roles: ['manager'] });

it('历史订单保留零值主体，旧批次的本周回单、改期和异常仍归属原主体', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seedArchive(handle);
    const performance = performanceQueries({ db: handle.db, clock: { today: () => week.to }, timeZone: 'Asia/Shanghai' });
    const getSuppliers = makeGetSupplierPerformance({ performance });
    const getBuyers = makeGetBuyerLoad({ performance });
    const suppliers = await getSuppliers(week, actor);
    const buyers = await getBuyers(week, actor);
    expect(suppliers.rows.map((row) => row.partyId)).toEqual(['changed', 'quiet', 'returned']);
    expect(suppliers.rows[0]).toMatchObject({ dateChanges: { numerator: 1 }, openExceptions: { numerator: 1 } });
    expect(suppliers.rows[1]).toMatchObject({ dueBatches: { numerator: 0 }, onTime: { denominator: 0 } });
    expect(suppliers.rows[2]?.noteReturnDays).toMatchObject({ n: 1, numerator: 6 });
    expect(buyers.rows.map((row) => row.buyer.id)).toEqual(['changed', 'quiet', 'returned', 'without-batch']);
    expect(buyers.rows[0]).toMatchObject({ openLines: 0, openBatches: 0, openExceptions: 1 });
    expect(buyers.rows[1]).toMatchObject({ openLines: 0, openBatches: 0, openExceptions: 0 });
    expect(buyers.rows[3]).toMatchObject({ openLines: 1, openBatches: 0 });

    const material = { ...week, lane: 'material' as const };
    expect((await getSuppliers(material, actor)).rows.map((row) => row.partyId)).toEqual(['quiet']);
    const finished = await getBuyers({ ...week, lane: 'finished' }, actor);
    expect(finished.rows.map((row) => row.buyer.id)).toEqual(['changed', 'returned', 'without-batch']);

    const facts = await performance.load(week, 'metrics');
    const report = assembleWeeklyReport({ weekStart: week.from, facts, previous: null, sources: [] });
    expect(report.suppliers).toEqual(suppliers.rows);
    expect(report.buyers).toEqual(buyers.rows);
    expect(report.exceptions).toEqual({ opened: 1, closed: 0 });
    expect(facts.kpi.batches.map((batch) => batch.id)).toEqual(['returned']);
    expect(facts.kpi.lines.map((line) => line.id)).toEqual(['without-batch']);
    expect(Object.keys(facts.batchLabels)).toEqual(['returned']);
  } finally {
    await handle.close();
  }
});

async function seedArchive(handle: AppHandle) {
  await handle.exec(`
    insert into purchase_orders (id, created_at, updated_at, po_format, related_po_raws, lane, supplier_party_id)
    select id, now(), now(), 'OTHER', '{}', case when id = 'quiet' then 'material' else 'finished' end, id
    from (values ('quiet'), ('changed'), ('returned'), ('without-batch')) as sample(id);
    insert into order_lines (id, created_at, updated_at, purchase_order_id, lane, buyer_user_id, origin, missing_in_latest_import, stage, stage_changed_at)
    select id, now(), now(), id, lane, id, 'manual', false, case when id = 'without-batch' then 'awaiting_date' else 'done' end, now()
    from purchase_orders;
    insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id, status, status_changed_at, origin, first_confirmed_date)
    select id, now(), now(), id, 1, 1, '件', 'warehouse', 'received', now(), 'manual', '2024-01-01'
    from order_lines where id <> 'without-batch';
    insert into batch_date_changes (id, batch_id, field, old_value, new_value, changed_by, changed_at)
    values ('change', 'changed', 'dateBuyerConfirmed', '2024-01-01', '2024-01-02', 'changed', '2026-11-01T16:00:00Z');
    insert into exceptions (id, created_at, updated_at, order_line_id, batch_id, type, note, status, opened_by)
    values ('exception', '2026-11-04', '2026-11-04', 'changed', 'changed', 'quality', '合成异常', 'open', 'changed');
    insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
    values ('shipment', now(), now(), 'returned', 1, '2026-10-29', 'manual', 'returned', '{"kind":"verified","unit":"件","evidence":"合成单","reviewReason":null}');
    insert into delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, created_by)
    values ('note', now(), now(), 'returned', 'returned', '2026-11-04', 'returned');
  `);
}

it('看板排除已关闭异常，周报按业务周保留新开或关闭的记录', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seedArchive(handle);
    await handle.exec(`
      insert into exceptions (id, created_at, updated_at, order_line_id, type, note, status, opened_by, closed_at)
      values ('history', '2024-01-02', now(), 'quiet', 'quality', '历史关闭', 'closed', 'buyer', '2024-01-05'),
        ('first', '2025-01-01', now(), 'returned', 'quality', '周初关闭', 'closed', 'buyer', '2026-11-01T16:00:00Z'),
        ('last', '2026-11-08T15:59:59Z', now(), 'changed', 'quality', '周末创建', 'closed', 'buyer', '2026-11-08T16:00:00Z'),
        ('same-week', '2026-11-03', now(), 'changed', 'quality', '周内创建并关闭', 'closed', 'buyer', '2026-11-07');
    `);
    for (const timeZone of ['Asia/Shanghai', '+0800']) {
      const performance = performanceQueries({ db: handle.db, clock: { today: () => week.to }, timeZone });
      const facts = await performance.load(week, 'metrics');
      const report = assembleWeeklyReport({ weekStart: week.from, facts, previous: null, sources: [] });
      expect(report.exceptions).toEqual({ opened: 3, closed: 2 });
      const getBuyers = makeGetBuyerLoad({ performance });
      const { rows } = await getBuyers({ ...week, lane: 'finished' }, actor);
      expect(rows.find((row) => row.buyer.id === 'quiet')).toMatchObject({ openLines: 0, openExceptions: null });
      expect(facts.kpi.exceptions).toHaveLength(4);
      for (const view of ['suppliers', 'buyers'] as const) {
        const dashboard = await performance.load(week, view);
        expect(dashboard.kpi.exceptions).toMatchObject([{ status: 'open', buyerUserId: 'changed' }]);
      }
    }
  } finally {
    await handle.close();
  }
});
