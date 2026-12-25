import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { composeReporting } from '../../apps/server/src/composition/reporting.js';
import { localDate } from '../../packages/domain/src/index.js';
import { createDb, migrate } from '../../packages/persistence/src/index.js';
import { anActor, FixedClock } from '../../packages/testkit/src/index.js';
import { commitAfterFirstSelect } from './read-interleave.js';

const url = process.env.SW_PG_URL;
const weekStart = localDate('2099-03-02');
const before = '2099-03-02T00:00:00.000Z';
const after = '2099-03-04T00:00:00.000Z';

function fixture(key: string) {
  return `
    insert into purchase_orders(id, created_at, updated_at, po_format, related_po_raws, lane)
      values ('${key}', now(), now(), 'NONE', '{}', 'finished');
    insert into order_lines(id, created_at, updated_at, purchase_order_id, lane, name_raw, origin, missing_in_latest_import, stage, stage_changed_at)
      values ('${key}', now(), now(), '${key}', 'finished', '合成报表', 'manual', false, 'awaiting_shipment', now());
    insert into delivery_batches(id, created_at, updated_at, order_line_id, seq, planned_qty, planned_unit, receiver_party_id,
      date_buyer_confirmed, first_confirmed_date, status, status_changed_at, origin)
      values ('${key}', now(), now(), '${key}', 1, 10, '件', '仓库', '${weekStart}', '${weekStart}', 'confirmed', now(), 'manual');
    insert into import_batches(id, created_at, updated_at, file_id, template, factory_party_id, file_meta,
      created_by, status, stats, decisions, committed_at)
      values ('${key}', now(), now(), '${key}', 'factory-progress-v1', '${key}', '{}', '采购', 'committed', '{}', '{}', '${before}')`;
}

it.skipIf(!url)('并发取消批次与更新来源时，本周冻结数据和来源时间取自同一快照，重生成才可见变更', async () => {
  if (!url) throw new Error('需要 SW_PG_URL');
  const writer = await createDb({ driver: 'pg', url });
  const reader = await createDb({ driver: 'pg', url });
  const key = randomUUID();
  const ids: string[] = [];
  try {
    await migrate(writer);
    await writer.exec(fixture(key));
    const api = composeReporting({ db: reader.db, clock: new FixedClock(after), timeZone: 'Asia/Shanghai', secret: 'synthetic' });
    const actor = anActor('manager');
    const generate = async () => {
      const { reportId } = await api.generate({ weekStart }, actor);
      ids.push(reportId);
      return api.get({ reportId }, actor);
    };
    const changed = commitAfterFirstSelect(reader.db, {
      table: 'delivery_batches',
      write: () => writer.exec(`
        update delivery_batches set status = 'cancelled' where id = '${key}';
        update import_batches set committed_at = '${after}' where id = '${key}'`),
    });
    const first = await generate();
    expect(changed()).toBe(true);
    const next = await generate();
    expect(first.data.overview.dueBatches.value).toBe(next.data.overview.dueBatches.value + 1);
    expect(first.data.notes.sources.find((x) => x.factoryPartyId === key)?.lastCommittedAt).toBe(before);
    expect(next.data.notes.sources.find((x) => x.factoryPartyId === key)?.lastCommittedAt).toBe(after);
    expect((await api.get({ reportId: first.id }, actor)).data).toEqual(first.data);
  } finally {
    try {
      for (const id of ids) await writer.exec(`delete from audit_log where entity_id = '${id}'; delete from weekly_reports where id = '${id}'`);
      await writer.exec(`
        delete from delivery_batches where id = '${key}'; delete from order_lines where id = '${key}';
        delete from purchase_orders where id = '${key}'; delete from import_batches where id = '${key}'`);
    } finally {
      await Promise.all([reader.close(), writer.close()]);
    }
  }
});
