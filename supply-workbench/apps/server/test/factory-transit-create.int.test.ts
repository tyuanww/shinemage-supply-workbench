import { OrderLineDetailSchema } from '@sw/contracts';
import { entityId } from '@sw/domain';
import { factoryReportRepository, importBatchRepository, orderLineRepository, ownerAssignmentRepository, partyRepository, settingsRepository } from '@sw/persistence';
import { expect, it } from 'vitest';
import { aParty } from '../../../packages/testkit/src/index.js';
import { loginAs } from './helpers/server.js';
import { openProcurementImport } from './helpers/procurement-import.js';
import { buyer } from './helpers/synthetic-imports.js';

it('从在途行新建订单，写负责人归属并挂接原报表', async () => {
  const { app, handle, close } = await openProcurementImport();
  try {
    const { db } = handle;
    const factory = aParty();
    await partyRepository(db).save(factory);
    const at = '2026-11-18T00:00:00.000Z';
    const batchId = entityId('new-line-transit-batch');
    await importBatchRepository(db).save({
      id: batchId, createdAt: at, updatedAt: at, fileId: entityId('new-line-transit-file'),
      template: 'factory-progress-v1', factoryPartyId: factory.id, status: 'committed',
      fileMeta: {}, stats: {}, decisions: {}, createdBy: buyer.id, committedBy: buyer.id,
      committedAt: at, rolledBackBy: null, rolledBackAt: null, error: null,
    });
    const rowId = entityId('new-line-transit-row');
    const reports = factoryReportRepository(db);
    await reports.save({
      id: rowId, importBatchId: batchId, factoryPartyId: factory.id, sheetName: '在途订单汇总', rowNo: 4,
      raw: {}, fingerprint: 'new-line-transit-row', linkedOrderLineId: null, linkStatus: 'unlinked', linkReason: null,
      kind: 'in_transit', shipment: null, demand: null,
      inTransit: { poRaw: 'PO20260827000032', poNorm: 'PO20260827000032', nameRaw: '合成成品', itemCodeRaw: '70007022', barcodeRaw: null, qtyRequired: 18 },
    });
    const headers = { cookie: await loginAs(app, 'buyer') };
    const create = (buyerUserId: string) => app.inject({
      method: 'POST', url: `/api/v1/factory-reports/in-transit/${rowId}/create-line`, headers, payload: { buyerUserId },
    });
    const rejected = await create('missing-user');
    expect(rejected.statusCode, rejected.body).toBe(400);
    expect(rejected.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect((await reports.get(rowId)).linkedOrderLineId).toBeNull();

    const response = await create(buyer.id);
    expect(response.statusCode, response.body).toBe(200);
    const { line } = OrderLineDetailSchema.parse(response.json());
    const persisted = await orderLineRepository(db).get(line.id);
    expect(persisted).toMatchObject({ origin: 'from_factory_in_transit', nameRaw: '合成成品', qtyOrdered: 18, buyerUserId: buyer.id });
    const { ownWarehousePartyId } = await settingsRepository(db).get();
    expect(ownWarehousePartyId).not.toBeNull();
    expect(persisted.receiverPartyId).toBe(ownWarehousePartyId);
    expect(await ownerAssignmentRepository(db).findCurrent(line.id)).toMatchObject({ source: 'manual', ownerUserId: buyer.id });
    expect(await reports.get(rowId)).toMatchObject({ linkStatus: 'manual', linkedOrderLineId: line.id });
    expect((await create(buyer.id)).statusCode).toBe(409);
    expect(await handle.exec("select count(*)::int as total from audit_log where action = 'line.create'"))
      .toMatchObject([{ rows: [{ total: 1 }] }]);
  } finally {
    await close();
  }
});
