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
