import { expect, it } from 'vitest';
import {
  makeAdoptFactoryShipment, makeAssignLines, makeCancelLine, makeCloseException, makeCreateBatch,
  makeRecordShipment, makeReopenLine, makeUndoRecord, makeUpdateLine, makeVoidRecord,
} from '../../packages/application/src/follow-up/index.js';
import { makeGenerateWorkItems, makeUpdateWorkItem } from '../../packages/application/src/plan/index.js';
import { entityId, localDate, orderLineId, UNDO_WINDOW_SECONDS } from '../../packages/domain/src/index.js';
import type { AppHandle } from '../../packages/persistence/src/client.js';
import { countAudit } from '../../packages/persistence/src/repositories/audit-log.js';
import { deliveryBatchRepository } from '../../packages/persistence/src/repositories/delivery-batches.js';
import { exceptionRepository } from '../../packages/persistence/src/repositories/notes.js';
import { orderLineRepository } from '../../packages/persistence/src/repositories/order-lines.js';
import { planUnitOfWork, workItemEventRepository, workItemRepository } from '../../packages/persistence/src/repositories/plan/index.js';
import { userRepository } from '../../packages/persistence/src/repositories/users.js';
import { aUser, anException, FixedClock } from '../../packages/testkit/src/index.js';
import { blockedOnPostgres, clock, gate, seedLine, seedOtherFactoryReport, settled, url, wait, withFixture, writes } from './factory-demand-generation-fixture.js';

it.skipIf(url === undefined)('单行与批量同时认领未派单订单，只有先提交的采购保留负责人', async () => {
  await withFixture(async ({ main, competing, applicationName, sample }) => {
    await seedLine({ db: main.db, sample, id: sample.lineId, fields: { buyerUserId: null } });
    const secondBuyer = { ...sample.reviewer, roles: sample.buyer.roles };
    const users = userRepository(main.db);
    for (const actor of [sample.buyer, secondBuyer]) await users.save(aUser({ id: actor.id }));
    const paused = gate();
    const first = makeUpdateLine(writes(main.db, { afterAudit: () => paused.hold() }));
    const claim = first({ lineId: sample.lineId, buyerUserId: sample.buyer.id }, sample.buyer);
    const second = makeAssignLines(writes(competing.db));
    const later = await overlap({ main, applicationName, paused, first: claim, later: () => second({ lineIds: [sample.lineId], buyerUserId: secondBuyer.id }, secondBuyer) });
    await expect(later.result).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await orderLineRepository(main.db).get(sample.lineId)).toMatchObject({ buyerUserId: sample.buyer.id });
    expect(await countAudit(main.db, sample.lineId)).toBe(1);
  });
}, 15000);

it.skipIf(url === undefined)('取消保留并发改派，重开从已提交的取消状态开始', async () => {
  await withFixture(async ({ main, competing, applicationName, sample }) => {
    await seedLine({ db: main.db, sample, id: sample.lineId, fields: { buyerUserId: null } });
    await userRepository(main.db).save(aUser({ id: sample.buyer.id }));
    const paused = gate();
    const owner = makeAssignLines(writes(main.db, { afterAudit: () => paused.hold() }));
    const assigned = owner({ lineIds: [sample.lineId], buyerUserId: sample.buyer.id }, sample.buyer);
    const input = { lineId: sample.lineId, reason: '合成测试调整' };
    const cancel = makeCancelLine(writes(competing.db));
    const cancellation = await overlap({ main, applicationName, paused, first: assigned, later: () => cancel(input, sample.buyer) });
    await expect(cancellation.result).resolves.toEqual({ lineId: sample.lineId });
    const lines = orderLineRepository(main.db);
    expect(await lines.get(sample.lineId)).toMatchObject({ buyerUserId: sample.buyer.id, stage: 'cancelled', cancelReason: input.reason });

    await makeReopenLine(writes(main.db))(input, sample.buyer);
    const pausedCancel = gate();
    const nextCancel = makeCancelLine(writes(main.db, { afterAudit: () => pausedCancel.hold() }))(input, sample.buyer);
    const reopen = makeReopenLine(writes(competing.db));
    const reopening = await overlap({ main, applicationName, paused: pausedCancel, first: nextCancel, later: () => reopen(input, sample.buyer) });
    await expect(reopening.result).resolves.toEqual({ lineId: sample.lineId });
    expect(await lines.get(sample.lineId)).toMatchObject({ buyerUserId: sample.buyer.id, cancelledAt: null, cancelReason: null });
  });
}, 15000);

it.skipIf(url === undefined).each(['close', 'undo'] as const)('关闭异常与 %s 重叠时仅保留第一项操作', async (firstCommand) => {
  await withFixture(async ({ main, competing, applicationName, sample }) => {
    await seedLine({ db: main.db, sample, id: sample.lineId });
    const exceptionId = entityId(`${sample.id}-exception`);
    const exceptions = exceptionRepository(main.db);
    await exceptions.save(anException({ id: exceptionId, orderLineId: sample.lineId, openedBy: sample.buyer.id, createdAt: clock.now() }));
    const paused = gate();
    const primary = writes(main.db, { afterAudit: () => paused.hold() });
    const first = firstCommand === 'close'
      ? makeCloseException(primary)({ exceptionId, closeNote: '首次关闭' }, sample.buyer)
      : makeUndoRecord(primary)({ kind: 'exception', recordId: exceptionId }, sample.buyer);
    const secondBuyer = { ...sample.reviewer, roles: sample.buyer.roles };
    const close = makeCloseException(writes(competing.db));
    const later = await overlap({ main, applicationName, paused, first, later: () => close({ exceptionId, closeNote: '随后关闭' }, secondBuyer) });
    if (firstCommand === 'close') {
      await expect(later.result).rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { state: 'closed' } });
      expect(await exceptions.get(exceptionId)).toMatchObject({ closedBy: sample.buyer.id, closeNote: '首次关闭' });
      await expect(makeUndoRecord(writes(main.db))({ kind: 'exception', recordId: exceptionId }, sample.buyer))
        .rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { state: 'closed' } });
    } else {
      await expect(later.result).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(await exceptions.find(exceptionId)).toBeUndefined();
    }
    expect(await countAudit(main.db, exceptionId)).toBe(1);
  });
}, 15000);

it.skipIf(url === undefined)('里程碑的生成快照过期时保留已修改任务和唯一创建事件', async () => {
  await withFixture(async ({ main, competing, sample }) => {
    await seedLine({ db: main.db, sample, id: sample.lineId });
    const { batchId } = await makeCreateBatch(writes(main.db))({ lineId: sample.lineId, plannedQty: 10,
      dateBuyerConfirmed: localDate('2026-11-30'), receiverPartyId: sample.factoryId }, sample.buyer);
    const paused = gate();
    const primary = planUnitOfWork(main.db);
    const secondary = { ...writes(competing.db), uow: planUnitOfWork(competing.db) };
    const input = { batchIds: [batchId] };
    const delayed = makeGenerateWorkItems({ ...secondary, uow: { run: (fn) => primary.run((tx) => fn({
      ...tx,
      workItems: { ...tx.workItems, async listBySubjects(subjects) {
        const before = await tx.workItems.listBySubjects(subjects);
        await paused.hold();
        return before;
      } },
    })) } })(input, sample.buyer);
    const items = workItemRepository(competing.db);
    const subject = { subjectType: 'delivery_batch' as const, subjectId: batchId };
    let id: ReturnType<typeof entityId> | undefined;
    try {
      await Promise.race([paused.entered, delayed]);
      await expect(makeGenerateWorkItems(secondary)(input, sample.buyer)).resolves.toEqual({ created: 1, skipped: 0 });
      const [item] = await items.listBySubjects([subject]);
      if (item === undefined) throw new Error('没有生成里程碑');
      id = item.id;
      await expect(makeUpdateWorkItem(secondary)({ workItemId: id, expectedVersion: 0, title: '调整交接安排' }, sample.buyer))
        .resolves.toMatchObject({ version: 1 });
    } finally {
      paused.release();
      await Promise.allSettled([delayed]);
    }
    await expect(delayed).resolves.toEqual({ created: 0, skipped: 1 });
    if (id === undefined) throw new Error('没有可核对的里程碑');
    expect(await items.listBySubjects([subject])).toMatchObject([{ id, version: 1, title: '调整交接安排' }]);
    const events = await workItemEventRepository(main.db).listByWorkItem(id, 10);
    expect(events.filter((event) => event.kind === 'created')).toHaveLength(1);
    expect(await countAudit(main.db, id)).toBe(2);
  });
}, 15000);

it.skipIf(url === undefined)('不同订单并发采纳同一工厂出货只记一次，作废后可以重新采纳', async () => {
  await withFixture(async ({ main, competing, applicationName, sample }) => {
    const other = orderLineId(`${sample.id}-other`);
    for (const id of [sample.lineId, other]) await seedLine({ db: main.db, sample, id });
    const create = makeCreateBatch(writes(main.db));
    const firstBatch = await create({ lineId: sample.lineId, plannedQty: 10, receiverPartyId: sample.factoryId }, sample.buyer);
    const secondBatch = await create({ lineId: other, plannedQty: 10, receiverPartyId: sample.factoryId }, sample.buyer);
    const { rowId } = await seedOtherFactoryReport(main.db, { sample, kind: 'shipment' });
    const input = { rowId, qty: 3, shippedOn: localDate('2026-11-27') };
    const paused = gate();
    const first = makeAdoptFactoryShipment(writes(main.db, { afterAudit: () => paused.hold() }));
    const adopted = first({ ...input, batchId: firstBatch.batchId }, sample.buyer);
    const adoptAgain = makeAdoptFactoryShipment(writes(competing.db));
    const later = await overlap({ main, applicationName, paused, first: adopted,
      later: () => adoptAgain({ ...input, batchId: secondBatch.batchId }, sample.buyer) });
    await expect(later.result).rejects.toMatchObject({ code: 'STATE_CONFLICT', details: { state: 'adopted' } });
    const { shipmentId } = await adopted;
    const batches = deliveryBatchRepository(main.db);
    expect((await batches.getWithRecords(firstBatch.batchId)).shipments).toMatchObject([{ id: shipmentId, qty: 3 }]);
    expect((await batches.getWithRecords(secondBatch.batchId)).shipments).toHaveLength(0);
    const afterUndoWindow = new FixedClock(clock.now());
    afterUndoWindow.advance(UNDO_WINDOW_SECONDS + 1);
    await makeVoidRecord({ ...writes(main.db), clock: afterUndoWindow })({ kind: 'shipment', recordId: shipmentId, reason: '合成作废' }, { ...sample.buyer, roles: ['admin'] });
    const moved = await adoptAgain({ ...input, batchId: secondBatch.batchId }, sample.buyer);
    expect(await batches.findAdoptedShipment(rowId)).toEqual({ ...moved, batchId: secondBatch.batchId });
  });
}, 15000);

it.skipIf(url === undefined)('相同发货操作的并发重试返回首次记录，数量和审计只写一次', async () => {
  await withFixture(async ({ main, competing, applicationName, sample }) => {
    await seedLine({ db: main.db, sample, id: sample.lineId });
    const { batchId } = await makeCreateBatch(writes(main.db))({ lineId: sample.lineId, plannedQty: 10, receiverPartyId: sample.factoryId }, sample.buyer);
    const shipmentId = entityId(`${sample.id}-shipment-attempt`);
    const input = { batchId, attemptShipmentId: shipmentId, qty: 3.14159, shippedOn: localDate('2026-11-27') };
    const paused = gate();
    const first = makeRecordShipment(writes(main.db, { afterAudit: () => paused.hold() }))(input, sample.buyer);
    const retry = makeRecordShipment(writes(competing.db));
    const later = await overlap({ main, applicationName, paused, first, later: () => retry(input, sample.buyer) });
    await expect(later.result).resolves.toEqual(await first);
    expect((await deliveryBatchRepository(main.db).getWithRecords(batchId)).shipments).toMatchObject([{ id: shipmentId, qty: 3.1416 }]);
    expect(await countAudit(main.db, shipmentId)).toBe(1);
  });
}, 15000);

async function overlap<T>({ main, applicationName, paused, first, later }: { readonly main: AppHandle; readonly applicationName: string;
  readonly paused: ReturnType<typeof gate>; readonly first: Promise<unknown>; readonly later: () => Promise<T> }) {
  let action: ReturnType<typeof settled<T>> | undefined;
  try {
    await Promise.race([paused.entered, first]);
    action = settled(later());
    await expect.poll(() => action?.isDone() || blockedOnPostgres(main, applicationName), wait).toBe(true);
  } finally {
    paused.release();
    await Promise.allSettled(action === undefined ? [first] : [first, action.result]);
  }
  await first;
  if (action === undefined) throw new Error('未启动第二个事务');
  return action;
}
