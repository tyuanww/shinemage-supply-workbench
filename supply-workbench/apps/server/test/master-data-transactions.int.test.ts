import { devAuth } from '@sw/auth';
import { PartyAliasViewSchema, listResponseSchema } from '@sw/contracts';
import { entityId, type ItemCode, type PartyAlias } from '@sw/domain';
import {
  aliasRepository, createDb, deliveryBatchRepository, itemCodeRepository, itemRepository, migrate,
  orderLineRepository, purchaseOrderRepository, schema, seed, userDirectory, type AppHandle,
} from '@sw/persistence';
import { expect, it } from 'vitest';
import { aBatch, aPurchaseOrder, anOrderLine, FixedClock } from '../../../packages/testkit/src/index.js';
import { composeMasterData } from '../src/composition/master-data.js';
import { buildHttpApp, type HttpApp } from '../src/http/app.js';
import { registerMasterDataRoutes } from '../src/http/master-data/routes.js';
import { loginAs } from './helpers/server.js';

const createdAt = '2026-10-12T00:00:00.000Z';
const reviewedAt = '2026-10-13T00:00:00.000Z';
const reviewerId = '0199f0a0-0000-7000-8000-000000000004';

it('批量建物料失败后整批回滚，重试提交物料、编码、订单行和审计', async () => {
  await withMasterData(async ({ app, handle }) => {
    const { db } = handle;
    const codes = itemCodeRepository(db);
    const lines = orderLineRepository(db);
    const first: ItemCode = {
      id: entityId('bulk-pack-code'), codeRaw: '30007201', codeNorm: '30007201', codeType: 'pack_30',
      createdAt, updatedAt: createdAt, status: 'pending', itemId: null,
    };
    const second: ItemCode = { ...first, id: entityId('bulk-erp-code'), codeRaw: '70007202', codeNorm: '70007202', codeType: 'erp_70' };
    const order = aPurchaseOrder();
    const line = anOrderLine({ purchaseOrderId: order.id, itemCodeRaw: first.codeRaw });
    const batch = { ...aBatch().confirmedOn('2026-10-20').build(), orderLineId: line.id };
    await purchaseOrderRepository(db).save(order);
    await lines.save(line);
    await deliveryBatchRepository(db).save(batch);
    await codes.save(first);
    await codes.save(second);

    const reviewer = await loginAs(app, 'reviewer');
    const buyer = await loginAs(app, 'buyer');
    const codeIds = [first.id, second.id];
    const create = (cookie: string, ids: string[]) => app.inject({
      method: 'POST', url: '/api/v1/master/codes/bulk-create-items', headers: { cookie }, payload: { codeIds: ids },
    });
    const assertUnchanged = async () => {
      expect(await codes.get(first.id)).toEqual(first);
      expect(await codes.get(second.id)).toEqual(second);
      expect(await lines.get(line.id)).toEqual(line);
      expect(await db.select().from(schema.items)).toEqual([]);
      expect(await db.select().from(schema.auditLog)).toEqual([]);
    };

    const denied = await create(buyer, codeIds);
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { action: 'master.review' } } });
    await assertUnchanged();

    const missing = await create(reviewer, [...codeIds, 'missing-code']);
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'NOT_FOUND', details: { id: 'missing-code' } } });
    await assertUnchanged();

    await handle.exec(`CREATE FUNCTION suppress_line_projection() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RETURN NULL; END $$;
      CREATE TRIGGER suppress_line_projection BEFORE UPDATE ON order_lines FOR EACH ROW
        WHEN (OLD.stage IS DISTINCT FROM NEW.stage) EXECUTE FUNCTION suppress_line_projection()`);
    const conflict = await create(reviewer, codeIds);
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'order_line.updated_at' } } });
    await assertUnchanged();
    await handle.exec('DROP TRIGGER suppress_line_projection ON order_lines');

    await handle.exec("ALTER TABLE audit_log ADD CONSTRAINT reject_bulk_audit CHECK (action <> 'code.bulk-create')");
    const auditFailure = await create(reviewer, codeIds);
    expect(auditFailure.statusCode).toBe(500);
    expect(auditFailure.json()).toMatchObject({ error: { code: 'INTERNAL' } });
    await assertUnchanged();
    await handle.exec('ALTER TABLE audit_log DROP CONSTRAINT reject_bulk_audit');

    const result = await create(reviewer, codeIds);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ created: 2 });
    for (const pending of [first, second]) {
      const code = await codes.get(pending.id);
      if (code.itemId === null) throw new Error('编码未关联新物料');
      expect(code).toEqual({ ...pending, itemId: code.itemId, status: 'approved', updatedAt: reviewedAt });
      expect(await itemRepository(db).get(code.itemId)).toMatchObject({ displayName: pending.codeRaw, kind: 'unknown' });
    }
    expect(await db.select().from(schema.items)).toHaveLength(2);
    expect(await lines.get(line.id)).toMatchObject({
      itemId: (await codes.get(first.id)).itemId,
      stage: 'awaiting_shipment', nextDueBatchId: batch.id, nextDueDate: '2026-10-20',
    });
    expect(await db.select().from(schema.auditLog)).toEqual([expect.objectContaining({
      actorUserId: reviewerId, action: 'code.bulk-create', entity: '物料', before: null, after: { created: 2 },
    })]);
  });
});

it('驳回别名的权限、原因和审计写入均有校验，重试后可回读驳回历史', async () => {
  await withMasterData(async ({ app, handle }) => {
    const aliases = aliasRepository(handle.db);
    const pending: PartyAlias = {
      id: entityId('pending-alias'), rawName: '合成待审别名', normName: '合成待审别名',
      createdAt, updatedAt: createdAt, status: 'pending', partyId: null, seenCount: 3, seenBatchCount: 0,
      firstSeenImportBatchId: null, reviewedBy: null, reviewedAt: null,
    };
    await aliases.save(pending);
    const reviewer = await loginAs(app, 'reviewer');
    const buyer = await loginAs(app, 'buyer');
    const reason = '与已登记主体无法核对';
    const reject = ({ cookie = reviewer, id = pending.id, text = ` ${reason} ` }: { cookie?: string; id?: string; text?: string } = {}) => app.inject({
      method: 'POST', url: `/api/v1/master/aliases/${id}/reject`, headers: { cookie }, payload: { reason: text },
    });
    const audit = () => handle.db.select().from(schema.auditLog);
    const assertUnchanged = async () => {
      expect(await aliases.get(pending.id)).toEqual(pending);
      expect(await audit()).toEqual([]);
    };

    const denied = await reject({ cookie: buyer });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { action: 'master.review' } } });
    await assertUnchanged();

    const blank = await reject({ text: '  ' });
    expect(blank.statusCode).toBe(400);
    expect(blank.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    await assertUnchanged();

    const missing = await reject({ id: 'missing-alias' });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'NOT_FOUND', details: { id: 'missing-alias' } } });
    expect(await aliases.find('missing-alias')).toBeUndefined();
    await assertUnchanged();

    await handle.exec("ALTER TABLE audit_log ADD CONSTRAINT reject_alias_audit CHECK (action <> 'alias.reject')");
    const auditFailure = await reject();
    expect(auditFailure.statusCode).toBe(500);
    expect(auditFailure.json()).toMatchObject({ error: { code: 'INTERNAL' } });
    await assertUnchanged();
    await handle.exec('ALTER TABLE audit_log DROP CONSTRAINT reject_alias_audit');

    const rejected = { ...pending, updatedAt: reviewedAt, status: 'rejected', reviewedBy: reviewerId, reviewedAt };
    const result = await reject();
    expect(result.statusCode).toBe(200);
    const view = PartyAliasViewSchema.parse(result.json());
    expect(view).toMatchObject({ id: pending.id, status: 'rejected', partyId: null, reviewedBy: reviewerId });
    expect(Date.parse(view.reviewedAt ?? '')).toBe(Date.parse(reviewedAt));
    expect(await aliases.get(pending.id)).toEqual(rejected);
    expect(await audit()).toEqual([expect.objectContaining({
      actorUserId: reviewerId, action: 'alias.reject', entity: '别名', entityId: pending.id,
      before: pending, after: { ...rejected, reason },
    })]);
    const list = await app.inject({ url: '/api/v1/master/aliases?status=rejected', headers: { cookie: reviewer } });
    expect(list.statusCode).toBe(200);
    expect(listResponseSchema(PartyAliasViewSchema).parse(list.json()).items).toEqual([view]);
  });
});

async function withMasterData(run: (sample: { app: HttpApp; handle: AppHandle }) => Promise<void>): Promise<void> {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    await seed(handle.exec);
    const master = composeMasterData({ db: handle.db, clock: new FixedClock(reviewedAt), timeZone: 'Asia/Shanghai' });
    const app = await buildHttpApp({
      auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'dev-code', secret: '0123456789abcdef0123456789abcdef' }),
      register: (server) => registerMasterDataRoutes(server, master),
    });
    try {
      await run({ app, handle });
    } finally {
      await app.close();
    }
  } finally {
    await handle.close();
  }
}
