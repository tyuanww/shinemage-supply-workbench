import { withProcurementFixture } from './procurement-fixture.js';
import { expect, it } from 'vitest';
import { makeCreateLine, makeCreateLineFromInTransit } from '../../packages/application/src/follow-up/index.js';
import type { PoMasterPayload } from '../../packages/application/src/ports/parsed-rows.js';
import { entityId, parsePoCell, type EntityId, type ImportRow, type OrderLine } from '../../packages/domain/src/index.js';
import {
  auditRepository, createUnitOfWork, deliveryBatchRepository, importBatchRepository, orderLineRepository,
  placeholderStores, procurementRepository, purchaseOrderRepository, requireDatabase, seed, type AppHandle,
} from '../../packages/persistence/src/index.js';
import { makeCommitImport } from '../application/commit-import-fixture.js';
import { transit } from './transit-fixture.js';
import { blockedOnPostgres, clock, gate, settled, url, wait, writes } from './factory-demand-generation-fixture.js';

it.skipIf(url === undefined)('采购总表写入期间手工创建同单号时复用手工采购单', async () => {
  await withProcurementFixture('allowOtherImports', async ({ main, competing, sample }) => {
    const firstNumber = sample.poRaw;
    const secondNumber = `P0${firstNumber.slice(2)}`;
    const batchId = entityId(`${sample.importId}-po-create`);
    const first = poRow(batchId, { rowNo: 2, poNumber: firstNumber, name: '总表成品一', status: '待发货' });
    const second = poRow(batchId, { rowNo: 3, poNumber: secondNumber, name: '总表成品二', status: '部分发货' });
    const imports = importBatchRepository(main.db);
    const createManual = makeCreateLine(writes(competing.db));
    let manual: ReturnType<typeof createManual> | undefined;
    let attempts = 0;
    const uow = createUnitOfWork(main.db, (transaction) => {
      attempts += 1;
      if (attempts > 2) throw new Error('采购总表提交只应重试一次');
      const db = requireDatabase(transaction);
      const lines = orderLineRepository(db);
      const imports = importBatchRepository(db);
      return {
        ...placeholderStores(), audit: auditRepository(db), batches: deliveryBatchRepository(db),
        imports: { ...imports, async listPoMasterPresence() {
          if (imports.listPoMasterPresence === undefined) throw new Error('需要真实的采购来源查询');
          const candidates = await imports.listPoMasterPresence();
          return candidates.filter(({ id }) => id === first.id + ':line' || id === second.id + ':line');
        } },
        procurement: procurementRepository(db), purchaseOrders: purchaseOrderRepository(db),
        orderLines: {
          ...lines,
          async insertImportedMany(entities: readonly OrderLine[]) {
            await lines.insertImportedMany(entities);
            if (manual === undefined && entities.some(({ nameRaw }) => nameRaw === first.parsed.nameRaw.value)) {
              manual = createManual({
                lane: 'finished', poRaw: secondNumber, nameRaw: '手工成品', qtyOrdered: 4, receiverPartyId: sample.factoryId,
              }, sample.buyer);
              await manual;
            }
          },
        },
      };
    });

    try {
      await imports.save({
        ...await imports.get(sample.importId), id: batchId, fileId: batchId, template: 'po-master-v1',
        status: 'parsed', revision: 1, committedAt: null, committedBy: null,
      });
      await imports.saveRows([first, second]);
      const receipt = await makeCommitImport({ clock, uow })({ importBatchId: batchId, expectedRevision: 1 }, sample.buyer);
      expect(receipt).toEqual({ importBatchId: batchId });
      expect(await imports.get(batchId)).toMatchObject({ status: 'committed', revision: 2 });
      if (manual === undefined) throw new Error('首条导入行写入后没有触发手工建单');

      const lines = orderLineRepository(main.db);
      const orders = purchaseOrderRepository(main.db);
      const manualLine = await lines.get((await manual).lineId);
      const firstOrders = await orders.listByPoNorm(firstNumber);
      const [firstOrder] = firstOrders;
      expect(firstOrders).toHaveLength(1);
      if (firstOrder === undefined) throw new Error('缺少第一个单号的采购单');
      expect((await orders.listByPoNorm(secondNumber)).map(({ id }) => id)).toEqual([manualLine.purchaseOrderId]);

      const firstLines = await lines.listByPurchaseOrder(firstOrder.id);
      const secondLines = await lines.listByPurchaseOrder(manualLine.purchaseOrderId);
      expect(firstLines).toHaveLength(1);
      expect(secondLines).toHaveLength(2);
      expect(manualLine).toMatchObject({ origin: 'manual', nameRaw: '手工成品', qtyOrdered: 4, currentSnapshotId: null });
      const [firstLine] = firstLines;
      const secondLine = secondLines.find(({ id }) => id !== manualLine.id);
      if (firstLine === undefined || secondLine === undefined) throw new Error('缺少导入订单行');
      expect(firstLine).toMatchObject({ origin: 'import_po_master', nameRaw: '总表成品一', qtyOrdered: 10 });
      expect(secondLine).toMatchObject({ origin: 'import_po_master', nameRaw: '总表成品二', qtyOrdered: 10 });
      const appliedRows = [...await imports.listRows(batchId)].sort((a, b) => a.rowNo - b.rowNo);
      expect(appliedRows.map(({ id, action, targetId }) => ({ id, action, targetId }))).toEqual([
        { id: first.id, action: 'create', targetId: firstLine.id },
        { id: second.id, action: 'create', targetId: secondLine.id },
      ]);
      expect(await queryRows(main, `
        select id, order_line_id, import_row_id, data from order_line_snapshots
        where import_batch_id = '${batchId}' order by import_row_id
      `)).toEqual([
        { id: firstLine.currentSnapshotId, order_line_id: firstLine.id, import_row_id: first.id, data: { statusReported: first.parsed.statusReported } },
        { id: secondLine.currentSnapshotId, order_line_id: secondLine.id, import_row_id: second.id, data: { statusReported: second.parsed.statusReported } },
      ]);
      expect(await queryRows(main, `
        select action, entity_id from audit_log where actor_user_id = '${sample.buyer.id}' order by action
      `)).toEqual([
        { action: 'import.commit', entity_id: batchId },
        { action: 'line.create', entity_id: manualLine.id },
      ]);
    } finally {
      await main.exec(`
        delete from order_line_snapshots where import_batch_id = '${batchId}';
        delete from order_lines where purchase_order_id in (
          select id from purchase_orders where po_norm in ('${firstNumber}', '${secondNumber}')
        );
        delete from purchase_orders where po_norm in ('${firstNumber}', '${secondNumber}');
        delete from import_rows where import_batch_id = '${batchId}';
        delete from procurement_import_files where import_batch_id = '${batchId}';
        delete from import_batches where id = '${batchId}';
      `);
    }
  });
}, 15000);

function poRow(batchId: EntityId, { rowNo, poNumber, name, status }: {
  readonly rowNo: number; readonly poNumber: string; readonly name: string; readonly status: string;
}): ImportRow & { readonly parsed: PoMasterPayload } {
  const po = parsePoCell(poNumber);
  const empty = { raw: null, value: null };
  return {
    id: entityId(`${batchId}:${rowNo}`), importBatchId: batchId, sheetName: '采购订单总表', rowNo,
    raw: {}, issues: [], action: 'create', targetId: null, skipReason: null,
    parsed: {
      po: { raw: po.raw, value: { ...po.value, poRaw: po.raw } }, nameRaw: { raw: name, value: name },
      qtyOrdered: { raw: '10', value: 10 }, statusReported: { raw: status, value: status },
      oaDemandRef: empty, supplierRaw: empty, barcodeRaw: empty, oaSubmittedOn: empty, oaRequiredOn: empty,
      plannedDurationDays: empty, actualStartOn: empty, firstDeliveryOn: empty, actualEndOn: empty,
      actualDurationDays: empty, factoryStockReported: empty, shippedQtyReported: empty, qtyDiffReported: empty,
    },
  };
}

async function queryRows(handle: AppHandle, statement: string): Promise<readonly unknown[]> {
  const result = await handle.exec(statement);
  if (result !== null && typeof result === 'object' && 'rows' in result && Array.isArray(result.rows)) return result.rows;
  throw new Error('预期 PostgreSQL 返回行集');
}

it.skipIf(!url)('在途转单尚未提交时，总表确认等待并复用同一成品采购单', async () => {
  await withProcurementFixture('allowOtherImports', async ({ main, competing, sample, applicationName }) => {
    await seed(main.exec);
    const rowId = await transit(main.db, { sample, index: 1, number: sample.poRaw });
    const batchId = entityId(sample.id + '-po-transit');
    const row = poRow(batchId, { rowNo: 2, poNumber: sample.poRaw, name: '总表成品', status: '待发货' });
    const imports = importBatchRepository(main.db);
    await imports.save({
      ...await imports.get(sample.importId), id: batchId, fileId: batchId, template: 'po-master-v1',
      status: 'parsed', revision: 1, committedAt: null, committedBy: null,
    });
    await imports.saveRow(row);
    const uow = createUnitOfWork(competing.db, (transaction) => {
      const db = requireDatabase(transaction);
      const source = importBatchRepository(db);
      return {
        ...placeholderStores(), audit: auditRepository(db), batches: deliveryBatchRepository(db),
        imports: { ...source, async listPoMasterPresence() {
          if (!source.listPoMasterPresence) throw new Error('需要采购来源查询');
          return (await source.listPoMasterPresence()).filter(({ id }) => id === row.id + ':line');
        } },
        procurement: procurementRepository(db), purchaseOrders: purchaseOrderRepository(db), orderLines: orderLineRepository(db),
      };
    });
    const hold = gate();
    const create = makeCreateLineFromInTransit(writes(main.db, { afterLineSave: hold.hold }));
    const commit = makeCommitImport({ clock, uow });
    const creating = create({ rowId }, sample.buyer);
    let committing: ReturnType<typeof commit> | undefined;
    try {
      await Promise.race([hold.entered, creating]);
      expect(hold.hasEntered()).toBe(true);
      const pending = settled(commit({ importBatchId: batchId, expectedRevision: 1 }, sample.buyer));
      committing = pending.result;
      await expect.poll(() => pending.isDone() || blockedOnPostgres(main, applicationName), wait).toBe(true);
      expect(pending.isDone()).toBe(false);
      hold.release();
      const [created] = await Promise.all([creating, committing]);
      const lines = orderLineRepository(main.db);
      const transitLine = await lines.get(created.lineId);
      const imported = await lines.get(row.id + ':line');
      expect(imported.purchaseOrderId).toBe(transitLine.purchaseOrderId);
      expect(await purchaseOrderRepository(main.db).listByPoNorm(sample.poRaw)).toHaveLength(1);
      expect((await imports.get(batchId)).status).toBe('committed');
    } finally {
      hold.release();
      await Promise.allSettled([creating, committing]);
      await main.exec(`
        delete from factory_in_transit_rows where id = '${rowId}';
        delete from order_line_snapshots where import_batch_id = '${batchId}';
        delete from order_lines where id = '${row.id}:line';
        delete from import_rows where import_batch_id = '${batchId}';
        delete from procurement_import_files where import_batch_id = '${batchId}';
        delete from import_batches where id = '${batchId}';
      `);
    }
  });
}, 15000);
