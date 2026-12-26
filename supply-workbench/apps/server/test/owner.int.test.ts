import { devAuth } from '@sw/auth';
import { createDb, migrate, orderLineRepository, ownerAssignmentRepository, purchaseOrderRepository, seed, userDirectory } from '@sw/persistence';
import { expect, it } from 'vitest';
import { aPurchaseOrder, anOrderLine } from '../../../packages/testkit/src/index.js';
import { composeOwner } from '../src/composition/owner.js';
import { buildHttpApp } from '../src/http/app.js';
import { registerOwnerRoutes } from '../src/http/owner/routes.js';
import { loginAs } from './helpers/server.js';

it('多行指派失败时回滚当前归属和审计，重试成功后可回读', async () => {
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
  try {
    const headers = { cookie: await loginAs(app, 'admin') };
    const buyerId = '0199f0a0-0000-7000-8000-000000000002';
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
