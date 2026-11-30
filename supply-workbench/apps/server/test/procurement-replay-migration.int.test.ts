import { createDb, importBatchRepository, latestDataSourcePublications, migrate, procurementRepository, schema, type AppDatabase } from '@sw/persistence';
import { expect, it } from 'vitest';
import { MIGRATIONS } from '../../../packages/persistence/src/migrate.js';
import { procurementSubmission } from '../../../packages/persistence/src/queries/imports/procurement.js';
import { procurementScheduleDates } from '../../../packages/persistence/src/queries/plan/procurement-schedule.js';
import { storeProgressOf } from '../../../packages/persistence/src/queries/store-progress/rows.js';

const migration = '0036_procurement_replay_registry';
const stamp = '2026-11-01T00:00:00.000Z';
const latest = '2026-11-02T00:00:00.000Z';
const fileId = 'a'.repeat(64);
const orderLineId = 'legacy-line';
const candidate = 'legacy-candidate';
const sheetName = '采购订单总表';
const firstBatch = 'legacy-first';
const latestBatch = 'legacy-latest';

it('回填重传登记后仍读取同原件的两次历史发布，只有带重传标记的批次回到首次回执', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle, MIGRATIONS.filter(({ id }) => id < migration));
    await seedLegacyPublications(handle.db);
    const procurement = procurementRepository(handle.db);
    expect(await procurement.originalBatchId(fileId)).toBeNull();
    await verifyOrderSources(handle.db);

    await migrate(handle, MIGRATIONS.filter(({ id }) => id <= migration));
    expect(await procurement.originalBatchId(fileId)).toBe(firstBatch);
    await verifyOrderSources(handle.db);
    await expect(procurementSubmission(handle.db, firstBatch)).resolves.toMatchObject({ originalBatchId: firstBatch });
    await expect(procurementSubmission(handle.db, latestBatch)).resolves.toMatchObject({ originalBatchId: latestBatch });

    const replay = 'legacy-replay';
    await insertReceipt(handle.db, { id: replay, committedAt: '2026-11-03T00:00:00.000Z', fileMeta: { procurementReplayOf: firstBatch } });
    await verifyOrderSources(handle.db);
    await expect(procurementSubmission(handle.db, replay)).resolves.toMatchObject({ originalBatchId: firstBatch });
  } finally {
    await handle.close();
  }
});

async function verifyOrderSources(db: AppDatabase) {
  const parsed = { oaSubmittedOn: { raw: '2026-11-01', value: '2026-11-01' } };
  expect(await importBatchRepository(db).listCurrentPoMasterRows?.([candidate])).toEqual([{ candidateKey: candidate, parsed }]);
  const schedule = await procurementScheduleDates(db, orderLineId);
  expect(schedule.observations.map(({ importBatchId }) => importBatchId)).toEqual([firstBatch, latestBatch]);
  const progress = await storeProgressOf(db, [orderLineId]);
  expect(progress.get(orderLineId)?.sources).toEqual([{ importBatchId: latestBatch, sheetName, rowNo: 2, oaRaw: null }]);
  const publications = await latestDataSourcePublications(db)(['po-master-v1']);
  expect(publications.get('po-master-v1')?.batchId).toBe(latestBatch);
}

async function seedLegacyPublications(db: AppDatabase) {
  const times = { createdAt: stamp, updatedAt: stamp };
  const orderId = 'legacy-po';
  await db.insert(schema.purchaseOrders).values({
    ...times, id: orderId, lane: 'finished', poFormat: 'OTHER', relatedPoRaws: [],
  });
  await db.insert(schema.orderLines).values({
    ...times, id: orderLineId, purchaseOrderId: orderId, lane: 'finished', origin: 'import_po_master',
    currentSnapshotId: 'latest-snapshot', candidateKey: candidate, missingInLatestImport: false, stage: 'no_batch', stageChangedAt: stamp,
  });
  await insertReceipt(db, { id: firstBatch, committedAt: stamp, fileMeta: {} });
  await insertReceipt(db, { id: latestBatch, committedAt: latest, fileMeta: {} });
  await db.insert(schema.orderLineSnapshots).values([
    { id: 'first-snapshot', orderLineId, importBatchId: firstBatch, importRowId: firstBatch + '-row', data: {} },
    { id: 'latest-snapshot', orderLineId, importBatchId: latestBatch, importRowId: latestBatch + '-row', data: {} },
  ]);
}

async function insertReceipt(db: AppDatabase, { id, committedAt, fileMeta }: {
  readonly id: string;
  readonly committedAt: string;
  readonly fileMeta: { readonly procurementReplayOf?: string };
}) {
  await db.insert(schema.importBatches).values({
    id, fileId, fileMeta, committedAt, template: 'po-master-v1', status: 'committed',
    createdAt: committedAt, updatedAt: committedAt, createdBy: 'synthetic-buyer', committedBy: 'synthetic-buyer', decisions: {}, stats: {},
  });
  await db.insert(schema.importRows).values({
    id: id + '-row', importBatchId: id, sheetName, rowNo: 2, targetId: orderLineId, action: 'update',
    raw: {}, parsed: { oaSubmittedOn: { raw: '2026-11-01', value: '2026-11-01' } }, issues: [],
  });
}
