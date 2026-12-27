import { randomUUID } from 'node:crypto';
import { commitAfterFirstSelect } from './read-interleave.js';
import { expect, it } from 'vitest';
import { localDate } from '../../packages/domain/src/index.js';
import {
  auditQueries, createDb, followUpQueries, importQueries, listDeliveryRisks, masterDataQueries, migrate, planQueries,
  type AppDatabase,
} from '../../packages/persistence/src/index.js';

const url = process.env.SW_PG_URL;
const clock = { today: () => localDate('2026-12-01'), now: () => '2026-12-01T04:00:00Z' };
const timeZone = 'Asia/Shanghai';

type Page = { items: readonly unknown[]; page: { total: number } };
type Scenario = {
  name: string;
  table: string;
  seed: string;
  change: string;
  read: (db: AppDatabase, key: string) => Promise<Page>;
};

const order = `
  insert into purchase_orders(id, created_at, updated_at, po_format, related_po_raws, lane)
  values ('KEY', now(), now(), 'NONE', '{}', 'finished');
  insert into order_lines(id, created_at, updated_at, purchase_order_id, lane, buyer_user_id, name_raw,
    origin, missing_in_latest_import, stage, stage_changed_at)
  values ('KEY', now(), now(), 'KEY', 'finished', 'KEY', '合成订单', 'manual', false, 'awaiting_shipment', now())`;

const orderWithBatch = `${order};
  insert into delivery_batches(id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit,
    receiver_party_id, date_buyer_confirmed, status, status_changed_at, origin)
  values ('KEY', now(), now(), 'KEY', 1, 10, '件', '仓库', '2026-11-30', 'confirmed', now(), 'manual')`;

const scenarios: Scenario[] = [
  {
    name: '预览的冲突行被跳过', table: 'import_rows',
    seed: `insert into import_rows (id, import_batch_id, sheet_name, row_no, raw, parsed, issues, action)
      values ('KEY', 'KEY', '订单', 1, '{}', '{}', '[]', 'conflict')`,
    change: "update import_rows set action = 'skip' where id = 'KEY'",
    read: (db, key) => importQueries(db).listRows({ importBatchId: key, action: 'conflict' }),
  },
  {
    name: '排期任务完成', table: 'work_items',
    seed: `insert into work_items(id, created_at, updated_at, subject_type, kind, title, owner_user_id, planned_start,
      planned_end, status, priority, source) values ('KEY', now(), now(), 'standalone', 'task', '排期', 'KEY',
      '2026-12-01', '2026-12-01', 'planned', 'normal', 'manual')`,
    change: "update work_items set status = 'done' where id = 'KEY'",
    read: (db, key) => planQueries(db).listItems({ ownerUserId: key }),
  },
  {
    name: '订单转交其他采购', table: 'order_lines', seed: order,
    change: "update order_lines set buyer_user_id = null where id = 'KEY'",
    read: (db, key) => followUpQueries({ db, clock, timeZone }).list({ buyer: { kind: 'user', userId: key }, pageSize: 10 }),
  },
  {
    name: '逾期批次取消', table: 'delivery_batches',
    seed: orderWithBatch,
    change: "update delivery_batches set status = 'cancelled' where id = 'KEY'",
    read: (db, key) => listDeliveryRisks(db, { page: 1, store: 'all', buyerId: key, asOf: clock.today() }),
  },
  {
    name: '工厂上报完成关联', table: 'factory_stock_rows',
    seed: `insert into import_batches(id, created_at, updated_at, file_id, template, factory_party_id, file_meta,
      created_by, status, stats, decisions, committed_at)
      values ('KEY', now(), now(), 'KEY', 'factory-progress-v1', 'KEY', '{}', '采购', 'committed', '{}', '{}', now());
      insert into factory_stock_rows(id, created_at, updated_at, import_batch_id, factory_party_id, sheet_name,
        row_no, raw, fingerprint, link_status) values ('KEY', now(), now(), 'KEY', 'KEY', '库存', 1, '{}', 'KEY', 'unlinked')`,
    change: "update factory_stock_rows set link_status = 'manual', linked_order_line_id = 'KEY' where id = 'KEY'",
    read: (db, key) => masterDataQueries({ db, clock, timeZone }).listUnlinked({ factoryPartyId: key }),
  },
];

const audit = `insert into audit_log(id, actor_user_id, action, entity, entity_id, at)
  values ('KEY', '采购', 'line.create', '订单行', 'KEY', '2026-12-01')`;
const appended: Scenario = {
  name: '同一时间追加审计记录', table: 'audit_log', seed: audit,
  change: audit.replace("('KEY',", "('second-KEY',"),
  read: (db, key) => auditQueries(db).list({ entityId: key }),
};

it.skipIf(!url).each([...scenarios, appended])('PostgreSQL 分页中途发生 $name，本页和总数同一版本，刷新读新值', async (scenario) => {
  if (!url) throw new Error('需要 SW_PG_URL');
  const writer = await createDb({ driver: 'pg', url });
  const reader = await createDb({ driver: 'pg', url });
  const key = randomUUID();
  try {
    await migrate(writer);
    await writer.exec(scenario.seed.replaceAll('KEY', key));
    const read = () => scenario.read(reader.db, key);
    const during = commitAfterFirstSelect(reader.db, {
      table: scenario.table, write: () => writer.exec(scenario.change.replaceAll('KEY', key)),
    });
    const page = await read();
    expect(during()).toBe(true);
    expect([page.items.length, page.page.total]).toEqual([1, 1]);
    const next = await read();
    if (scenario === appended) {
      expect(next.items).toMatchObject([{ id: `second-${key}` }, { id: key }]);
      expect(next.page.total).toBe(2);
    } else {
      expect([next.items.length, next.page.total]).toEqual([0, 0]);
    }
  } finally {
    try {
      await writer.exec(`
        delete from audit_log where entity_id = '${key}';
        delete from work_items where id = '${key}';
        delete from delivery_batches where id = '${key}';
        delete from order_lines where id = '${key}';
        delete from purchase_orders where id = '${key}';
        delete from factory_stock_rows where id = '${key}';
        delete from import_rows where id = '${key}';
        delete from import_batches where id = '${key}';
      `);
    } finally {
      await Promise.all([writer.close(), reader.close()]);
    }
  }
});

it.skipIf(!url)('读取订单详情期间删除要货批次，本次仍返回原批次，刷新后批次消失', async () => {
  if (!url) throw new Error('需要 SW_PG_URL');
  const writer = await createDb({ driver: 'pg', url });
  const reader = await createDb({ driver: 'pg', url });
  const key = randomUUID();
  try {
    await migrate(writer);
    await writer.exec(orderWithBatch.replaceAll('KEY', key));
    const lines = followUpQueries({ db: reader.db, clock, timeZone });
    const deleted = commitAfterFirstSelect(reader.db, {
      table: 'delivery_batches',
      write: () => writer.exec(`delete from delivery_batches where id = '${key}'`),
    });
    const first = await lines.getDetail(key);
    expect(deleted()).toBe(true);
    expect(first.batches).toMatchObject([{ id: key, seq: 1 }]);
    expect((await lines.getDetail(key)).batches).toEqual([]);
  } finally {
    try {
      await writer.exec(`
        delete from delivery_batches where id = '${key}';
        delete from order_lines where id = '${key}';
        delete from purchase_orders where id = '${key}'`);
    } finally {
      await Promise.all([writer.close(), reader.close()]);
    }
  }
});
