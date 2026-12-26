import { devAuth } from '@sw/auth';
import { entityId } from '@sw/domain';
import { createDb, migrate, orderLineRepository, ownerAssignmentRepository, purchaseOrderRepository, seed, userDirectory } from '@sw/persistence';
import { expect, it } from 'vitest';
import { aPurchaseOrder, anOrderLine } from '../../../packages/testkit/src/index.js';
import { composeOwner } from '../src/composition/owner.js';
import { buildHttpApp } from '../src/http/app.js';
import { registerOwnerRoutes } from '../src/http/owner/routes.js';
import { loginAs } from './helpers/server.js';

const buyerId = '0199f0a0-0000-7000-8000-000000000002';

async function openOwner() {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seed(handle.exec);
  const { db } = handle;
  const order = aPurchaseOrder();
  const line = anOrderLine({ purchaseOrderId: order.id });
  const lines = orderLineRepository(db);
  const assignments = ownerAssignmentRepository(db);
  await purchaseOrderRepository(db).save(order);
  await lines.save(line);
  const owner = composeOwner({ db, timeZone: 'Asia/Shanghai' });
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(db), accessCode: 'dev-code', secret: '0123456789abcdef0123456789abcdef' }),
    register: (server) => registerOwnerRoutes(server, owner),
  });
  return { app, handle, line, lines, assignments };
}

it('多行指派失败时回滚当前归属和审计，重试成功后可回读', async () => {
  const { app, handle, line, lines, assignments } = await openOwner();
  try {
    const headers = { cookie: await loginAs(app, 'admin') };
    const assign = (lineIds: string[]) => app.inject({
      method: 'POST', url: '/api/v1/owners/assign', headers, payload: { lineIds, ownerUserId: buyerId },
    });
    const audit = () => handle.exec("select count(*)::int as total from audit_log where action = 'line.owner.assign'");

    expect((await assign([line.id, 'missing-line'])).statusCode).toBe(404);
    expect((await lines.get(line.id)).buyerUserId).toBeNull();
    expect(await assignments.findCurrent(line.id)).toBeUndefined();
    expect(await audit()).toMatchObject([{ rows: [{ total: 0 }] }]);

    const result = await assign([line.id]);
    expect(result.statusCode).toBe(200);
    expect(result.json()).toEqual({ updated: 1 });
    expect((await lines.get(line.id)).buyerUserId).toBe(buyerId);
    expect(await assignments.findCurrent(line.id)).toMatchObject({ ownerUserId: buyerId, source: 'manual' });
    expect(await audit()).toMatchObject([{ rows: [{ total: 1 }] }]);
  } finally {
    await app.close();
    await handle.close();
  }
});

it('待审负责人姓名无匹配时保留待审，匹配时写入当前归属和审计', async () => {
  const { app, handle, line, lines, assignments } = await openOwner();
  try {
    const nameRaw = '待匹配采购';
    const pendingId = entityId('pending-owner');
    const at = '2026-11-09T00:00:00.000Z';
    await assignments.save({
      id: pendingId, createdAt: at, updatedAt: at, effectiveAt: at, supersededAt: null,
      subjectType: 'order_line', subjectId: line.id, ownerUserId: null, ownerNameRaw: nameRaw,
      status: 'pending', source: 'po_master', sourceRef: null,
    });
    const headers = { cookie: await loginAs(app, 'admin') };
    const pending = () => app.inject({ url: '/api/v1/owners/pending', headers });
    const resolve = (ownerNameRaw: string) => app.inject({
      method: 'POST', url: '/api/v1/owners/resolve-pending', headers, payload: { ownerNameRaw, ownerUserId: buyerId },
    });
    const audit = () => handle.exec("select count(*)::int as total from audit_log where action = 'line.owner.resolve-pending'");

    const before = await pending();
    expect(before.statusCode).toBe(200);
    expect(before.json()).toEqual({ items: [{ id: pendingId, lineId: line.id, nameRaw, source: 'po_master', effectiveAt: at }] });
    const missing = await resolve('没有匹配的姓名');
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect((await pending()).json()).toEqual(before.json());
    expect((await lines.get(line.id)).buyerUserId).toBeNull();
    expect(await audit()).toMatchObject([{ rows: [{ total: 0 }] }]);

    const matched = await resolve(` ${nameRaw} `);
    expect(matched.statusCode).toBe(200);
    expect(matched.json()).toEqual({ updated: 1 });
    expect((await pending()).json()).toEqual({ items: [] });
    expect((await lines.get(line.id)).buyerUserId).toBe(buyerId);
    expect(await assignments.findCurrent(line.id)).toMatchObject({ status: 'assigned', ownerUserId: buyerId, source: 'mapping_import' });
    expect(await handle.exec("select superseded_at is not null as retired from owner_assignments where id = 'pending-owner'"))
      .toMatchObject([{ rows: [{ retired: true }] }]);
    expect(await audit()).toMatchObject([{ rows: [{ total: 1 }] }]);
  } finally {
    await app.close();
    await handle.close();
  }
});
