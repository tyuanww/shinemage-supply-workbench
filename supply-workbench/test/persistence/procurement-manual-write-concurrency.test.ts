import { withProcurementFixture } from './procurement-fixture.js';
import { expect, it } from 'vitest';
import { makeAssignLines, makeCancelLine, makeUpdateLine } from '../../packages/application/src/follow-up/index.js';
import type { PoMasterPayload } from '../../packages/application/src/ports/parsed-rows.js';
import { entityId, orderLineId, parsePoCell, type ImportRow } from '../../packages/domain/src/index.js';
import type { AppDatabase } from '../../packages/persistence/src/client.js';
import { importBatchRepository, orderLineRepository, userRepository } from '../../packages/persistence/src/index.js';
import { aUser, FixedClock } from '../../packages/testkit/src/index.js';
import { makeCommitImport } from '../application/commit-import-fixture.js';
import { blockedOnPostgres, clock, gate, seedLine, settled, url, wait, writes, type Sample } from './factory-demand-generation-fixture.js';

it.skipIf(url === undefined).each(['source', 'presence'] as const)('导入等待后不覆盖已完成的人工改派和取消（%s）', async (path) => {
  await withProcurementFixture('allowOtherImports', async ({ main, competing, sample }) => {
    await userRepository(main.db).save(aUser({ id: sample.buyer.id, roles: ['buyer'] }));
    await seedLine({ db: main.db, sample, id: sample.lineId, fields: { origin: 'import_po_master', qtyOrdered: 10 } });
    const lines = orderLineRepository(main.db);
    await lines.save({ ...await lines.get(sample.lineId), lane: 'finished' });
    const presentLine = path === 'source' ? sample.lineId : orderLineId(sample.id + '-still-present');
    if (presentLine !== sample.lineId) {
      await seedLine({ db: main.db, sample, id: presentLine, fields: { origin: 'import_po_master', qtyOrdered: 10 } });
      await lines.save({ ...await lines.get(presentLine), lane: 'finished' });
    }
    const imports = importBatchRepository(main.db);
    const base = await imports.get(sample.importId);
    const previousId = entityId(sample.importId + '-previous-po');
    const batchId = entityId(sample.importId + '-next-po');
    const header = { ...base, template: 'po-master-v1' as const, factoryPartyId: null };
    await imports.save({ ...header, id: previousId, fileId: previousId });
    await imports.saveRow(rowOf({ sample, batchId: previousId, qty: 10 }));
    await imports.save({ ...header, id: batchId, fileId: batchId, status: 'parsed', committedAt: null, committedBy: null });
    await imports.saveRow(rowOf({ sample, batchId, qty: 25, targetId: presentLine }));

    const paused = gate();
    const commit = makeCommitImport(pausedWrites(main.db, { lineId: sample.lineId, paused }));
    const importing = settled(commit({ importBatchId: batchId }, sample.buyer));
    try {
      await Promise.race([paused.entered, importing.result]);
      expect(paused.hasEntered()).toBe(true);
      const newer = new FixedClock('2026-11-28T00:00:10.000Z');
      const manual = { ...writes(competing.db), clock: newer };
      await makeUpdateLine(manual)({ lineId: sample.lineId, buyerUserId: sample.buyer.id }, sample.buyer);
      await makeCancelLine(manual)({ lineId: sample.lineId, reason: '采购确认取消' }, sample.buyer);
      paused.release();
      await expect(importing.result).resolves.toEqual({ importBatchId: batchId });
      expect(await orderLineRepository(main.db).get(sample.lineId)).toMatchObject({
        buyerUserId: sample.buyer.id, cancelledAt: newer.now(), cancelReason: '采购确认取消', updatedAt: newer.now(),
        qtyOrdered: path === 'source' ? 25 : 10,
        latestImportPresence: path === 'source' ? 'present' : 'missing',
      });
    } finally {
      paused.release();
      await Promise.allSettled([importing.result]);
      await main.exec(`
        delete from order_line_snapshots where order_line_id in ('${sample.lineId}', '${presentLine}');
        delete from import_rows where import_batch_id in ('${previousId}', '${batchId}');
        delete from procurement_import_files where import_batch_id in ('${previousId}', '${batchId}');
        delete from import_batches where id in ('${previousId}', '${batchId}');
      `);
    }
  });
}, 15000);

it.skipIf(url === undefined).each(['source', 'presence'] as const)('采购按 B→A 遇到按 A→B 的派单时可整事务重试（%s）', async (path) => {
  await withProcurementFixture('allowOtherImports', async ({ main, competing, sample, applicationName }) => {
    const a = sample.lineId;
    const b = orderLineId(sample.id + '-other');
    await userRepository(main.db).save(aUser({ id: sample.buyer.id, roles: ['buyer'] }));
    const lines = orderLineRepository(main.db);
    for (const id of [a, b]) {
      await seedLine({ db: main.db, sample, id, fields: { origin: 'import_po_master', qtyOrdered: 10 } });
      await lines.save({ ...await lines.get(id), lane: 'finished' });
    }
    const imports = importBatchRepository(main.db);
    const header = { ...await imports.get(sample.importId), template: 'po-master-v1' as const, factoryPartyId: null };
    const previousId = entityId(sample.importId + '-before-reverse');
    const batchId = entityId(sample.importId + '-reverse');
    await imports.save({ ...header, id: previousId, fileId: previousId });
    await imports.saveRow(rowOf({ sample, batchId: previousId, qty: 10, targetId: a }));
    await imports.save({ ...header, id: batchId, fileId: batchId, status: 'parsed', committedAt: null, committedBy: null });
    await imports.saveRow(rowOf({ sample, batchId, qty: 30, targetId: b, rowNo: 2 }));
    if (path === 'source') await imports.saveRow(rowOf({ sample, batchId, qty: 25, targetId: a }));

    const paused = gate();
    const importer = makeCommitImport(pausedWrites(main.db, { lineId: b, paused, timing: 'after' }));
    const importing = settled(importer({ importBatchId: batchId }, sample.buyer));
    let assigning: ReturnType<ReturnType<typeof makeAssignLines>> | undefined;
    try {
      await Promise.race([paused.entered, importing.result]);
      expect(paused.hasEntered()).toBe(true);
      const dispatch = settled(makeAssignLines(writes(competing.db))({ lineIds: [b, a], buyerUserId: sample.buyer.id }, sample.buyer));
      assigning = dispatch.result;
      await expect.poll(() => blockedOnPostgres(main, applicationName), wait).toBe(true);
      expect(dispatch.isDone()).toBe(false);
      paused.release();
      await expect(importing.result).resolves.toEqual({ importBatchId: batchId });
      await expect(assigning).resolves.toEqual({ updated: 2 });
      expect(await lines.get(b)).toMatchObject({ qtyOrdered: 30, buyerUserId: sample.buyer.id, latestImportPresence: 'present' });
      expect(await lines.get(a)).toMatchObject({
        qtyOrdered: path === 'source' ? 25 : 10,
        buyerUserId: sample.buyer.id,
        latestImportPresence: path === 'source' ? 'present' : 'missing',
      });
    } finally {
      paused.release();
      await Promise.allSettled([importing.result, assigning]);
      await main.exec(`
        delete from order_line_snapshots where order_line_id in ('${a}', '${b}');
        delete from import_rows where import_batch_id in ('${previousId}', '${batchId}');
        delete from procurement_import_files where import_batch_id in ('${previousId}', '${batchId}');
        delete from import_batches where id in ('${previousId}', '${batchId}');
      `);
    }
  });
}, 15000);

function pausedWrites(db: AppDatabase, { lineId, paused, timing = 'before' }: {
  readonly lineId: string; readonly paused: ReturnType<typeof gate>; readonly timing?: 'before' | 'after';
}) {
  const deps = writes(db);
  const uow: typeof deps.uow = {
    run: (effect) => deps.uow.run((tx) => effect({
      ...tx,
      imports: { ...tx.imports, listRows: async (id) => [...await tx.imports.listRows(id)].sort((a, b) => a.rowNo - b.rowNo) },
      orderLines: {
        ...tx.orderLines,
        async updateImportedMany(changes) {
          const shouldPause = changes.some(({ id }) => id === lineId) && !paused.hasEntered();
          if (shouldPause && timing === 'before') await paused.hold();
          await tx.orderLines.updateImportedMany(changes);
          if (shouldPause && timing === 'after') await paused.hold();
        },
      },
    })),
  };
  return { uow, clock };
}

function rowOf({ sample, batchId, qty, targetId = sample.lineId, rowNo = 3 }: {
  readonly sample: Sample; readonly batchId: ImportRow['importBatchId']; readonly qty: number; readonly targetId?: Sample['lineId']; readonly rowNo?: number;
}): ImportRow {
  const po = parsePoCell(sample.poRaw);
  const blank = { raw: null, value: null };
  const cell = <T extends string | number>(value: T) => ({ raw: String(value), value });
  const parsed: PoMasterPayload = {
    po: { raw: po.raw, value: { ...po.value, poRaw: po.raw } }, nameRaw: cell('合成采购订单'), barcodeRaw: cell(sample.code), qtyOrdered: cell(qty),
    oaDemandRef: blank, supplierRaw: blank, oaSubmittedOn: blank, oaRequiredOn: blank, plannedDurationDays: blank,
    actualStartOn: blank, firstDeliveryOn: blank, actualEndOn: blank, actualDurationDays: blank, factoryStockReported: blank,
    shippedQtyReported: blank, qtyDiffReported: blank, statusReported: blank,
  };
  return {
    id: entityId(batchId + ':' + rowNo), importBatchId: batchId, sheetName: '采购订单总表', rowNo, action: 'update',
    targetId, skipReason: null, issues: [], raw: parsed, parsed,
  };
}
