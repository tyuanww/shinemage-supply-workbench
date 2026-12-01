import { OrderLineRowSchema, listResponseSchema } from '@sw/contracts';
import { schema } from '@sw/persistence';
import { expect, it } from 'vitest';
import { at, seedLines } from './helpers/line-export-fixtures.js';
import { openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';

it('店铺交付按现有成品和本人范围返回开放未确认批次，不替换订单行的下一到货', async () => {
  const { app, handle, close } = await openProcurementImport({ isLocal: true });
  try {
    await seedLines(handle.db);
    await handle.db.insert(schema.deliveryBatches).values([
      { id: 'due-a', seq: 1, status: 'confirmed', dateBuyerConfirmed: '2026-10-01' },
      { id: 'pending-a', seq: 2, status: 'awaiting_date' },
      { id: 'shipped-a', seq: 3, status: 'shipped' },
      { id: 'closed-a', seq: 4, status: 'closed', closedAt: at },
      { id: 'cancelled-a', seq: 5, status: 'cancelled', cancelledAt: at },
      { id: 'unplanned-a', seq: 6, status: 'awaiting_date', dateFactoryRequired: null },
    ].map((batch) => ({
      orderLineId: 'line-a', plannedQty: '8', plannedUnit: '盒', receiverPartyId: 'recv-a', dateFactoryRequired: '2026-11-27',
      createdAt: at, updatedAt: at, statusChangedAt: at, origin: 'manual', ...batch,
    })));

    const api = await procurementImportClient(app, handle);
    const list = async (query: string) => listResponseSchema(OrderLineRowSchema).parse(await api.lines(query));
    const filter = 'lineIds=line-a&lineIds=line-c&buyer=me&pageSize=1&store=all';
    const ordinary = await list(`lane=finished&${filter}`);
    expect(ordinary.items).toHaveLength(1);
    expect(ordinary.items[0]?.deliveryRequirements).toBeUndefined();

    const optIn = await list(`lane=finished&${filter}&includeDeliveryRequirements=true`);
    expect(optIn.page).toEqual({ page: 1, pageSize: 1, total: 1 });
    expect(optIn.items).toMatchObject([{
      id: 'line-a',
      nextDue: ordinary.items[0]?.nextDue,
      deliveryRequirements: [
        { batchId: 'pending-a', seq: 2, dateFactoryRequired: '2026-11-27' },
        { batchId: 'shipped-a', seq: 3, dateFactoryRequired: '2026-11-27' },
      ],
    }]);
    expect(optIn.items[0]?.nextDue?.batchId).toBe('due-a');
    const material = await list('lane=material&store=all&lineIds=line-m&includeDeliveryRequirements=true');
    expect(material.items[0]?.deliveryRequirements).toBeUndefined();
    const unscoped = await list('lane=finished&lineIds=line-a&includeDeliveryRequirements=true');
    expect(unscoped.items[0]?.deliveryRequirements).toBeUndefined();
  } finally {
    await close();
  }
});

it('日常店铺交付只分页可见订单，OA 选项仍覆盖同范围的已完成和已取消订单', async () => {
  const { app, handle, close } = await openProcurementImport({ isLocal: true });
  try {
    await seedLines(handle.db);
    await handle.exec(`
      UPDATE order_lines SET stage = 'done' WHERE id = 'line-b';
      UPDATE order_lines SET stage = 'cancelled' WHERE id = 'line-c';
      INSERT INTO import_batches (id, created_at, updated_at, file_id, template, status, file_meta, stats, decisions, created_by, committed_at)
      SELECT id, now(), now(), id, 'po-master-v1', 'committed', meta::jsonb, '{}', '{}', 'test', now() + age * interval '1 day'
      FROM (VALUES ('old', -1, '{}'), ('current', 0, '{}'), ('replay', 1, '{"procurementReplayOf":"current"}')) AS fixture(id, age, meta);
      INSERT INTO import_rows (id, import_batch_id, sheet_name, row_no, raw, parsed, issues, action, target_id)
      SELECT id, batch, '采购订单', row_number() OVER (), '{}', jsonb_build_object('oaDemandRef', jsonb_build_object('raw', oa)), '[]', action, line
      FROM (VALUES ('old-line', 'old', 'line-b', 'CGSQ111', 'create'),
        ('done-line', 'current', 'line-b', 'XPKA（CN）００４２－２ / CGSQ300', 'update'),
        ('done-line-blank', 'current', 'line-b', NULL, 'update'),
        ('done-line-conflict', 'current', 'line-b', 'CGSQ999', 'conflict'),
        ('cancelled-line', 'current', 'line-c', 'XPKA(CN)555', 'update'),
        ('material-line', 'current', 'line-m', 'CGSQ401', 'create'),
        ('replay-line', 'replay', 'line-b', 'CGSQ888', 'create')) AS fixture(id, batch, line, oa, action);
      INSERT INTO procurement_observations (import_batch_id, sheet_name, row_no, finished_line_ids, material_line_id, reasons, fact)
      VALUES ('current', '达肤妍项目进度表', 2, ARRAY['line-b'], NULL, ARRAY[]::text[], '{}');
    `);
    const api = await procurementImportClient(app, handle);
    const scope = 'lane=finished&store=all&pageSize=1';
    const delivery = `${scope}&deliveryWorkspace=true`;
    const ordinary = listResponseSchema(OrderLineRowSchema).parse(await api.lines('lane=finished&store=all'));
    expect(ordinary.items.map(({ id }) => id)).toEqual(['line-a', 'line-b', 'line-c']);
    expect(await api.lines(delivery)).toMatchObject({
      page: { page: 1, pageSize: 1, total: 1 },
      items: [expect.objectContaining({ id: 'line-a', deliveryRequirements: [] })],
      deliveryOaOptions: ['CGSQ300', 'XPKA(CN)0042', 'XPKA(CN)555', 'unlinked'],
    });
    expect(await api.lines(`${delivery}&buyer=me`)).toMatchObject({
      deliveryOaOptions: ['CGSQ300', 'XPKA(CN)0042', 'unlinked'],
    });
    expect(await api.lines('lane=finished&store=dafuyan&deliveryWorkspace=true')).toMatchObject({
      items: [], page: { total: 0 }, deliveryOaOptions: ['CGSQ300', 'XPKA(CN)0042'],
    });
    expect(await api.lines(`${delivery}&page=2`)).not.toHaveProperty('deliveryOaOptions');
  } finally {
    await close();
  }
});
