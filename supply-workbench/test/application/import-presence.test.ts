import { entityId } from '../../packages/domain/src/index.js';
import { expect, it } from 'vitest';
import type { UnitOfWork } from '../../packages/application/src/ports/unit-of-work.js';
import type { ImportBatch, ImportRow } from '../../packages/domain/src/index.js';
import { makeCommitImport } from './commit-import-fixture.js';
import { anOrderLine, aUser, createMemory, FixedClock, SequentialIds } from '../../packages/testkit/src/index.js';

const at = '2026-10-12T00:00:00.000Z';

function cell<T>(value: T) {
  return { raw: value === null ? null : String(value), value };
}

function batch(id: string, factoryPartyId: ImportBatch['factoryPartyId'] = null): ImportBatch {
  return {
    id: entityId(id), createdAt: at, updatedAt: at, fileId: entityId('file-1'), template: 'po-master-v1', factoryPartyId,
    status: 'parsed', coverage: 'full_snapshot', fileMeta: null, stats: null,
    decisions: { issueDecisions: {}, rowSkips: [], conflictResolutions: [] }, createdBy: entityId('buyer-1'),
    committedBy: null, committedAt: null, rolledBackBy: null, rolledBackAt: null, error: null,
  };
}

function poRow(id: string, batchId: string): ImportRow {
  return {
    id: entityId(id), importBatchId: entityId(batchId), sheetName: '总表', rowNo: 2, raw: {},
    parsed: {
      oaDemandRef: cell(null), supplierRaw: cell('宜侬'), nameRaw: cell('海葡萄'), barcodeRaw: cell('2000000003023'), qtyOrdered: cell(10),
      oaSubmittedOn: cell(null), oaRequiredOn: cell(null), plannedDurationDays: cell(null),
      po: cell({ poRaw: 'PO1', poNorm: 'PO1', poFormat: 'OTHER', relatedPoRaws: [] }), actualStartOn: cell(null), firstDeliveryOn: cell(null), actualEndOn: cell(null),
      actualDurationDays: cell(null), factoryStockReported: cell(null), shippedQtyReported: cell(null), qtyDiffReported: cell(null), statusReported: cell('进行中'),
    },
    issues: [], action: 'create', targetId: null, skipReason: null,
  };
}

function namedRow(input: { readonly id: string; readonly batchId: string; readonly po: string; readonly name: string; readonly qty?: number }): ImportRow {
  const row = poRow(input.id, input.batchId);
  if (typeof row.parsed !== 'object' || row.parsed === null || Array.isArray(row.parsed)) return row;
  return { ...row, parsed: { ...row.parsed, po: cell({ poRaw: input.po, poNorm: input.po, poFormat: 'OTHER', relatedPoRaws: [] }), nameRaw: cell(input.name), qtyOrdered: cell(input.qty ?? 10) } };
}

function deps(memory: ReturnType<typeof createMemory>) {
  return { uow: memory.unitOfWork, clock: new FixedClock(at), ids: new SequentialIds() };
}

function buyer() {
  return aUser({ id: entityId('buyer-1'), roles: ['buyer'], name: '采购' });
}

it('不同工厂来源的全量导入不会互相标记缺失', async () => {
  const memory = createMemory();
  const commit = makeCommitImport(deps(memory));
  await memory.stores.imports.save(batch('source-a-1', entityId('factory-a')));
  await memory.stores.imports.saveRow(namedRow({ id: 'source-a-r1', batchId: 'source-a-1', po: 'PO-A', name: 'A品' }));
  await commit({ importBatchId: 'source-a-1' }, buyer());
  await memory.stores.imports.save(batch('source-b-1', entityId('factory-b')));
  await memory.stores.imports.saveRow(namedRow({ id: 'source-b-r1', batchId: 'source-b-1', po: 'PO-B', name: 'B品' }));
  await commit({ importBatchId: 'source-b-1' }, buyer());
  await memory.stores.imports.save(batch('source-a-2', entityId('factory-a')));
  await memory.stores.imports.saveRow({ ...namedRow({ id: 'source-a-r2', batchId: 'source-a-2', po: 'PO-A', name: 'A品' }), action: 'unchanged' });
  await commit({ importBatchId: 'source-a-2' }, buyer());

  expect((await memory.stores.orderLines.find('source-a-r1:line'))?.latestImportPresence).toBe('present');
  expect((await memory.stores.orderLines.find('source-b-r1:line'))?.latestImportPresence).toBe('not_applicable');
  expect((await memory.stores.orderLines.find('source-b-r1:line'))?.missingInLatestImport).toBe(false);
});

it('全量导入中被人工跳过的既有行仍算作已出现', async () => {
  const memory = createMemory();
  const commit = makeCommitImport(deps(memory));
  await memory.stores.imports.save(batch('skip-source-1'));
  await memory.stores.imports.saveRow(poRow('skip-source-r1', 'skip-source-1'));
  await commit({ importBatchId: 'skip-source-1' }, buyer());
  await memory.stores.imports.save(batch('skip-source-2'));
  await memory.stores.imports.saveRow({ ...poRow('skip-source-r2', 'skip-source-2'), action: 'skip', skipReason: '人工跳过' });
  await commit({ importBatchId: 'skip-source-2' }, buyer());

  expect((await memory.stores.orderLines.find('skip-source-r1:line'))?.latestImportPresence).toBe('present');
  expect((await memory.stores.orderLines.find('skip-source-r1:line'))?.missingInLatestImport).toBe(false);
});

it('没有一条匹配成品的采购回执可留档，但不会把现有订单标记为未出现', async () => {
  const memory = createMemory();
  const commit = makeCommitImport(deps(memory));
  await memory.stores.imports.save(batch('valid-snapshot'));
  await memory.stores.imports.saveRow(poRow('valid-snapshot-row', 'valid-snapshot'));
  await commit({ importBatchId: 'valid-snapshot' }, buyer());

  await memory.stores.imports.save(batch('skipped-only'));
  await memory.stores.imports.saveRow({
    ...namedRow({ id: 'skipped-only-row', batchId: 'skipped-only', po: 'PO-UNMATCHED', name: '未匹配品' }),
    action: 'skip', skipReason: '人工跳过',
  });
  await commit({ importBatchId: 'skipped-only' }, buyer());

  expect((await memory.stores.imports.get('skipped-only')).status).toBe('committed');
  expect(await memory.stores.orderLines.find('valid-snapshot-row:line')).toMatchObject({
    latestImportPresence: 'present', missingInLatestImport: false,
  });
});

it('总表合并独立的更新和缺失标记，在显式指定的冲突目标前写完前面的改动', async () => {
  const memory = createMemory();
  const writes: string[][] = [];
  const observed: (number | null)[] = [];
  const uow: UnitOfWork = { run: (run) => memory.unitOfWork.run((tx) => run({
    ...tx,
    orderLines: {
      ...tx.orderLines,
      updateImportedMany(changes) {
        writes.push(changes.map((change) => change.id));
        return tx.orderLines.updateImportedMany(changes);
      },
      async find(id) {
        const line = await tx.orderLines.find(id);
        if (line !== undefined) observed.push(line.qtyOrdered);
        return line;
      },
    },
  })) };
  const commit = makeCommitImport({ ...deps(memory), uow });
  const rows = ['A', 'B', 'C', 'D'].map((po, index) => ({
    ...namedRow({ id: po, batchId: 'first', po, name: po }), rowNo: index + 2,
  }));
  await memory.stores.imports.save(batch('first'));
  await memory.stores.imports.saveRows(rows);
  await commit({ importBatchId: 'first' }, buyer());
  writes.length = 0;
  await memory.stores.imports.save(batch('next'));
  for (const [index, po] of ['A', 'B', 'A'].entries()) {
    const row = namedRow({ id: 'next-' + index, batchId: 'next', po, name: po, qty: 20 + index });
    await memory.stores.imports.saveRow({ ...row, action: 'update', rowNo: index + 2, targetId: index === 2 ? entityId('A:line') : null });
  }
  await commit({ importBatchId: 'next' }, buyer());
  expect(observed).toEqual([20]);
  expect(writes).toEqual([['A:line', 'B:line'], ['A:line'], ['C:line', 'D:line']]);
  expect(await memory.stores.orderLines.get('A:line')).toMatchObject({ qtyOrdered: 22, latestImportPresence: 'present' });
  expect(await memory.stores.orderLines.get('D:line')).toMatchObject({ qtyOrdered: 10, latestImportPresence: 'missing' });
});

it('采购来源补丁只更新导入字段，不能清掉负责人或人工取消', async () => {
  const { orderLines } = createMemory().stores;
  const line = anOrderLine({ buyerUserId: buyer().id, cancelledAt: at, cancelReason: '保留人工决定', qtyOrdered: 5, unit: '瓶' });
  await orderLines.save(line);
  const patch = { updatedAt: at, buyerUserId: null, cancelledAt: null, cancelReason: null, qtyOrdered: null };
  await orderLines.updateImportedMany([{ id: line.id, patch }]);
  expect(await orderLines.get(line.id)).toEqual({ ...line, qtyOrdered: null });
});
