import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { daysInStage, localDate } from '../../packages/domain/src/index.js';
import { makeGetStuckBatches } from '../../packages/application/src/performance/index.js';
import { createDb, migrate, performanceQueries, type AppHandle } from '../../packages/persistence/src/index.js';
import { aUser } from '../../packages/testkit/src/index.js';

const today = localDate('2026-12-08');
const clock = { today: () => today };
const at = '2026-11-23T15:59:59.999Z';
const period = { from: today, to: today };
const manager = aUser({ roles: ['manager'] });

async function seed(handle: AppHandle, key: string) {
  await handle.exec(`
    insert into purchase_orders (id, created_at, updated_at, po_raw, po_format, related_po_raws, supplier_party_id, lane)
    values ('${key}', '${at}', '${at}', 'PO-1', 'OTHER', '{}', '${key}', 'finished'),
           ('${key}-other', '${at}', '${at}', 'PO-2', 'OTHER', '{}', 'other', 'finished');
    insert into order_lines (id, created_at, updated_at, purchase_order_id, lane, name_raw, origin, missing_in_latest_import, stage, stage_changed_at)
    values ('${key}', '${at}', '${at}', '${key}', 'finished', '原品名', 'manual', false, 'awaiting_shipment', '${at}'),
           ('${key}-other', '${at}', '${at}', '${key}-other', 'finished', '其他', 'manual', false, 'awaiting_shipment', '${at}');
    insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id, status, status_changed_at, origin, date_buyer_confirmed)
    values ('${key}-1', '${at}', '${at}', '${key}', 1, 10, '件', 'warehouse', 'confirmed', '${at}', 'manual', '2026-12-07'),
           ('${key}-2', '${at}', '${at}', '${key}', 2, 15, '件', 'warehouse', 'confirmed', '2026-11-23T16:00:00Z', 'manual', '2026-12-08'),
           ('${key}-3', '${at}', '${at}', '${key}-other', 1, 20, '件', 'warehouse', 'confirmed', '${at}', 'manual', '2026-12-07');
    insert into exceptions (id, created_at, updated_at, order_line_id, batch_id, type, note, status, opened_by)
    values ('${key}-a', '${at}', '${at}', '${key}', '${key}-1', 'quality', '外观', 'open', 'user'),
           ('${key}-b', '${at}', '${at}', '${key}', '${key}-1', 'quality', '包装', 'open', 'user');
    insert into line_factory_links (id, created_at, updated_at, order_line_id, factory_party_id, status, source, confidence, linked_at)
    values ('${key}-factory', '${at}', '${at}', '${key}', 'factory', 'manual', 'manual', 'manual', '${at}'),
           ('${key}-no-factory', '${at}', '${at}', '${key}-other', null, 'unlinked', 'manual', 'none', '${at}');
  `);
}

it('同订单行多批多异常不重复计数，按供应商和业务日筛选后保留完整分布', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle, 'supplier');
    for (const timeZone of ['Asia/Shanghai', '+0800']) {
      const performance = performanceQueries({ db: handle.db, clock, timeZone });
      const get = makeGetStuckBatches({ performance });
      const scoped = { ...period, supplierPartyId: 'supplier' };
      const result = await get({ ...scoped, lane: 'finished', cause: 'exception_open' }, manager);
      expect(result.kpis).toMatchObject({ openBatches: 2, overdue: 1 });
      expect(result.causeCounts).toMatchObject({ exception_open: 2, missing_factory: 0, aged_15: 1 });
      expect(result.items).toMatchObject([
        { batchId: 'supplier-1', daysInStage: 15, factoryLinked: true, exceptionOpen: true },
        { batchId: 'supplier-2', daysInStage: 14, factoryLinked: true, exceptionOpen: true },
      ]);
      const overdue = await get({ ...scoped, card: 'overdue', bucket: '15+' }, manager);
      expect(overdue.items.map(({ batchId }) => batchId)).toEqual(['supplier-1']);
      expect(overdue.distribution[0]?.buckets).toMatchObject({ '8-14': 1, '15+': 1 });
      const unlinked = await get({ ...period, cause: 'factory_demand_unlinked' }, manager);
      expect(unlinked.items.map(({ batchId }) => batchId)).toEqual(['supplier-3']);
      expect(await get({ ...scoped, lane: 'material' }, manager)).toMatchObject({ total: 0, kpis: { openBatches: 0 }, items: [] });
    }
  } finally {
    await handle.close();
  }
});

it('同一请求内保留跨午夜和同龄批次的口径，下一请求按新业务日计算', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle, 'scope');
    await handle.exec(`
      update purchase_orders set supplier_raw = ' 待审核供应商 ' where id = 'scope';
      update purchase_orders set supplier_party_id = 'scope', lane = 'material' where id = 'scope-other';
      update order_lines set buyer_user_id = 'buyer', barcode_raw = ' ＳＫＵ１ ' where id = 'scope';
      update order_lines set lane = 'material' where id = 'scope-other';
      delete from line_factory_links where id = 'scope-no-factory';
      insert into party_aliases (id, created_at, updated_at, raw_name, norm_name, status, seen_count)
      values ('alias', '${at}', '${at}', '待审核供应商', '待审核供应商', 'pending', 1);
      insert into products (id, created_at, updated_at, barcode_raw, barcode_base, sku_name, field_sources)
      values ('product', '${at}', '${at}', 'SKU1', 'SKU1', '无 BOM 商品', '{}');
      insert into delivery_batches (id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id, status, status_changed_at, origin)
      values ('scope-0', '${at}', '${at}', 'scope', 3, 5, '件', 'warehouse', 'awaiting_date', '${at}', 'manual');
    `);
    let asOf = today;
    const performance = performanceQueries({ db: handle.db, clock: { today: () => asOf }, timeZone: 'Asia/Shanghai' });
    const get = makeGetStuckBatches({ performance });
    const query = { ...period, supplierPartyId: 'scope', lane: 'finished' } as const;
    const result = await get(query, manager);
    expect(result.kpis).toMatchObject({ openBatches: 3, awaitingDate: 1, overdue: 1 });
    expect(result.causeCounts).toMatchObject({ supplier_pending: 3, bom_missing: 3, aged_15: 2 });
    expect(result.items).toMatchObject([
      { batchId: 'scope-0', stage: 'awaiting_date', daysInStage: 15, dateBuyerConfirmed: null, buyer: { id: 'buyer' } },
      { batchId: 'scope-1', stage: 'confirmed', daysInStage: 15, dateBuyerConfirmed: '2026-12-07', factoryLinked: true },
      { batchId: 'scope-2', stage: 'confirmed', daysInStage: 14, dateBuyerConfirmed: '2026-12-08', exceptionOpen: true },
    ]);
    expect((await get({ ...query, lane: 'material' }, manager)).items).toMatchObject([{
      batchId: 'scope-3', buyer: null, factoryLinked: false, factoryUnlinked: false,
      exceptionOpen: false, supplierAliasPending: false, bomMissing: false,
    }]);

    asOf = localDate('2026-12-09');
    const refreshed = await get(query, manager);
    expect(refreshed).toMatchObject({ asOf, kpis: { overdue: 2 }, causeCounts: { aged_15: 3 } });
    expect(refreshed.items.map(({ daysInStage }) => daysInStage)).toEqual([16, 16, 15]);
  } finally {
    await handle.close();
  }
});

const url = process.env.SW_PG_URL;
it.skipIf(url === undefined)('PostgreSQL 两次读取间订单行被更新，本页仍看到原值，下一次请求才读到新值', async () => {
  if (url === undefined) throw new Error('测试库未配置');
  const handle = await createDb({ driver: 'pg', url });
  const key = randomUUID();
  try {
    await migrate(handle);
    await seed(handle, key);
    const performance = performanceQueries({ db: handle.db, clock, timeZone: 'Asia/Shanghai' });
    const scope = { supplierPartyId: key };
    await performance.withStuckSnapshot(scope, async (snapshot) => {
      expect(snapshot.batches).toHaveLength(2);
      await handle.exec(`update order_lines set name_raw = '新品名' where id = '${key}'`);
      const details = await snapshot.details([key + '-2']);
      expect([...details.keys()]).toEqual([key + '-2']);
      expect(details.get(key + '-2')?.nameRaw).toBe('原品名');
    });
    const refreshed = await makeGetStuckBatches({ performance })({ ...period, ...scope }, manager);
    expect(refreshed.items.map((row) => row.nameRaw)).toEqual(['新品名', '新品名']);
  } finally {
    await handle.close();
  }
});

it('卡点停留天数与周报业务日一致，覆盖时区别名和夏令时变更', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle, 'west');
    for (const [timeZone, stageChangedAt, date] of [
      ['America/Los_Angeles', '2026-07-15T07:30:00Z', '2026-07-29'],
      ['PST', '2026-07-15T07:30:00Z', '2026-07-29'],
      ['America/Vancouver', '2026-12-01T07:30:00Z', '2026-12-15'],
    ] as const) {
      const asOf = localDate(date);
      await handle.exec(`update delivery_batches set status_changed_at = '${stageChangedAt}' where id = 'west-1'`);
      const performance = performanceQueries({ db: handle.db, clock: { today: () => asOf }, timeZone });
      const get = makeGetStuckBatches({ performance });
      const result = await get({ from: asOf, to: asOf, supplierPartyId: 'west' }, manager);
      const batch = result.items.find(({ batchId }) => batchId === 'west-1');
      expect(batch?.daysInStage, timeZone).toBe(daysInStage({ stageChangedAt, today: asOf, timeZone }));
    }
  } finally {
    await handle.close();
  }
});
