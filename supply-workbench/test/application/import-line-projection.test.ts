import { expect, it } from 'vitest';
import { makeCommitImport, type CommitImportDeps } from '../../packages/application/src/imports/index.js';
import type { UnitOfWork, UnitOfWorkStores } from '../../packages/application/src/ports/unit-of-work.js';
import { OrderLineLockBusy, StateConflictError } from '../../packages/application/src/shared/errors.js';
import { entityId, orderLineId, type ImportBatch } from '../../packages/domain/src/index.js';
import { aBatch, anActor, anOrderLine, createMemory, FixedClock } from '../../packages/testkit/src/index.js';

const at = '2026-10-21T00:00:00.000Z';
const actor = anActor('buyer');
const parsed: ImportBatch = {
  id: entityId('import-1'), createdAt: at, updatedAt: at, fileId: entityId('file-1'), template: 'owner-map-v1',
  factoryPartyId: null, status: 'parsed', fileMeta: {}, stats: {}, decisions: {}, createdBy: actor.id,
  committedBy: null, committedAt: null, rolledBackBy: null, rolledBackAt: null, error: null,
};

it('导入按锁定顺序分组读取批次，修复跨组订单行的阶段和下一交期', async () => {
  const memory = createMemory();
  const lines = Array.from({ length: 501 }, (_, index) => orderLineId(`line-${String(index).padStart(3, '0')}`));
  const reversed = [...lines].reverse();
  const first = orderLineId('line-000');
  const last = orderLineId('line-500');
  const stale = orderLineId('line-250');
  const earliest = { ...aBatch().confirmedOn('2026-10-25').build(), orderLineId: first, seq: 2, statusChangedAt: at };
  const later = { ...aBatch().confirmedOn('2026-10-30').build(), orderLineId: first };
  const cancelled = { ...aBatch().confirmedOn('2026-10-22').build(), status: 'cancelled' as const, cancelledAt: at, orderLineId: stale };
  for (const id of lines) await memory.stores.orderLines.save(anOrderLine({ id }));
  await memory.stores.orderLines.save(anOrderLine({ id: last, cancelledAt: at, stage: 'awaiting_date' }));
  await memory.stores.orderLines.save(anOrderLine({ id: stale, stage: 'awaiting_shipment', nextDueBatchId: cancelled.id, nextDueDate: cancelled.dateBuyerConfirmed }));
  const locks: string[] = [];
  let repeatedReads = 0;
  const batchReads: (readonly string[])[] = [];
  const conditionallySaved: string[] = [];
  const uow = useStores(memory, (tx) => ({
    ...tx,
    orderLines: {
      ...tx.orderLines,
      lockForImport(ids) {
        expect(ids).toEqual(lines);
        locks.push(...ids);
        return tx.orderLines.lockForImport(ids);
      },
      get: (id) => { repeatedReads += 1; return tx.orderLines.get(id); },
      saveConditional: async (line, updatedAt) => {
        conditionallySaved.push(line.id);
        const save = tx.orderLines.saveConditional;
        if (save === undefined) throw new Error('内存仓储缺少条件更新');
        return save(line, updatedAt);
      },
    },
    batches: {
      ...tx.batches,
      listByOrderLine: (id) => { batchReads.push([id]); return tx.batches.listByOrderLine(id); },
      listByOrderLines: (ids) => {
        expect(locks).toHaveLength(lines.length);
        batchReads.push(ids);
        return tx.batches.listByOrderLines(ids);
      },
    },
  }));

  const commit = await preparedImport({ memory, stores: { uow }, run: async ({ tx }) => {
    await tx.batches.save(later);
    await tx.batches.save(earliest);
    await tx.batches.save(cancelled);
    await tx.batches.save({ ...aBatch().build(), orderLineId: last });
    return { affectedLineIds: [last, ...reversed, first], presentLineIds: [] };
  } });
  await expect(commit()).resolves.toEqual({ importBatchId: parsed.id });
  expect(await memory.stores.imports.get(parsed.id)).toMatchObject({ status: 'committed' });
  expect(await memory.stores.orderLines.get(first)).toMatchObject({ stage: 'awaiting_shipment', stageChangedAt: at, nextDueBatchId: earliest.id, nextDueDate: '2026-10-25' });
  expect(await memory.stores.orderLines.get(stale)).toMatchObject({ stage: 'no_batch', nextDueBatchId: null, nextDueDate: null });
  expect(await memory.stores.orderLines.get(last)).toMatchObject({ stage: 'cancelled', stageChangedAt: at, nextDueBatchId: null, nextDueDate: null });
  expect(conditionallySaved).toEqual([first, stale, last]);
  expect(locks).toEqual(lines);
  expect(repeatedReads).toBe(0);
  expect(batchReads).toHaveLength(2);
  expect(Math.max(...batchReads.map((ids) => ids.length))).toBeLessThanOrEqual(500);
  expect(batchReads.flat()).toEqual(lines);
});

it('导入锁忙时回滚后单独等待忙行，再按序重读最新状态', async () => {
  const memory = createMemory();
  const first = anOrderLine({ id: orderLineId('a') });
  const busy = anOrderLine({ id: orderLineId('z') });
  await memory.stores.orderLines.save(first);
  await memory.stores.orderLines.save(busy);
  const wantedBatch = { ...aBatch().build(), orderLineId: busy.id };
  const locks: string[] = [];
  let hasWaited = false;
  const uow = useStores(memory, (tx) => ({
    ...tx,
    orderLines: {
      ...tx.orderLines,
      lockForImport(ids) {
        locks.push(...ids);
        if (ids.includes(busy.id) && !hasWaited) throw new OrderLineLockBusy(busy.id);
        return tx.orderLines.lockForImport(ids);
      },
    },
  }));
  const waitUow = useStores(memory, (tx) => ({
    ...tx,
    orderLines: {
      ...tx.orderLines,
      async lock(id, options) {
        expect(id).toBe(busy.id);
        expect(options?.noWait).toBeUndefined();
        expect(await tx.batches.find(wantedBatch.id)).toBeUndefined();
        hasWaited = true;
        await tx.orderLines.save({ ...busy, cancelledAt: at });
        return tx.orderLines.lock(id, options);
      },
    },
  }));
  const commit = await preparedImport({ memory, stores: { uow, waitUow }, run: async ({ tx }) => {
    await tx.batches.save(wantedBatch);
    return { affectedLineIds: [busy.id, first.id], presentLineIds: [] };
  } });

  await expect(commit()).resolves.toEqual({ importBatchId: parsed.id });
  expect(locks).toEqual([first.id, busy.id, first.id, busy.id]);
  expect(await memory.stores.orderLines.get(busy.id)).toMatchObject({ cancelledAt: at, stage: 'cancelled', nextDueBatchId: null });
  expect(await memory.stores.batches.get(wantedBatch.id)).toEqual(wantedBatch);
});

it('导入投影条件写入失败时回滚本次导入内容', async () => {
  const memory = createMemory();
  const line = anOrderLine();
  await memory.stores.orderLines.save(line);
  const batch = { ...aBatch().build(), orderLineId: line.id };
  const uow = useStores(memory, (tx) => ({ ...tx, orderLines: { ...tx.orderLines, saveConditional: async () => false } }));
  const commit = await preparedImport({ memory, stores: { uow }, run: async ({ tx }) => {
    await tx.batches.save(batch);
    return { affectedLineIds: [line.id], presentLineIds: [] };
  } });

  await expect(commit()).rejects.toBeInstanceOf(StateConflictError);
  expect(await memory.stores.batches.find(batch.id)).toBeUndefined();
  expect(await memory.stores.orderLines.get(line.id)).toEqual(line);
  expect(await memory.stores.imports.get(parsed.id)).toMatchObject({ status: 'parsed' });
});

function useStores(memory: ReturnType<typeof createMemory>, override: (tx: UnitOfWorkStores) => UnitOfWorkStores): UnitOfWork {
  return { run: (fn) => memory.unitOfWork.run((tx) => fn(override(tx))) };
}

async function preparedImport(input: {
  readonly memory: ReturnType<typeof createMemory>;
  readonly stores: Pick<CommitImportDeps, 'uow' | 'waitUow'>;
  readonly run: CommitImportDeps['executors'][number]['run'];
}) {
  await input.memory.stores.imports.save(parsed);
  const commit = makeCommitImport({ ...input.stores, clock: new FixedClock(at), executors: [{ template: parsed.template, run: input.run }] });
  return () => commit({ importBatchId: parsed.id }, actor);
}
