import { expect, it } from 'vitest';
import { devAuth } from '@sw/auth';
import { entityId, orderLineId } from '@sw/domain';
import { aliasRepository, createDb, migrate, orderLineRepository, partyRepository, productRepository, purchaseOrderRepository, seed, userDirectory } from '@sw/persistence';
import { aParty, aProduct, aPurchaseOrder, anOrderLine } from '../../../packages/testkit/src/index.js';
import { composeSearch } from '../src/composition/search.js';
import { buildHttpApp } from '../src/http/app.js';
import { registerSearchRoutes } from '../src/http/search/routes.js';
import { loginAs } from './helpers/server.js';
import { barcode, channels, itemCode, supplier } from './helpers/synthetic-imports.js';

it('少于 2 个字时搜索被拒绝', async () => {
  const opened = await open();
  try {
    const cookie = await loginAs(opened.app, 'buyer');
    const response = await opened.app.inject({ method: 'GET', url: '/api/v1/search?q=7', headers: { cookie } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('VALIDATION_FAILED');
  } finally {
    await opened.close();
  }
});

it('品号、主体名与渠道条码分别出现在对应搜索分组', async () => {
  const opened = await open();
  try {
    const party = aParty({ displayName: supplier });
    const order = aPurchaseOrder({ supplierPartyId: party.id });
    const line = anOrderLine({ purchaseOrderId: order.id, itemCodeRaw: itemCode });
    await partyRepository(opened.db).save(party);
    await purchaseOrderRepository(opened.db).save(order);
    await orderLineRepository(opened.db).save(line);
    for (const code of channels) {
      await productRepository(opened.db).save(aProduct({ barcodeRaw: code, barcodeBase: barcode }));
    }

    const cookie = await loginAs(opened.app, 'buyer');
    const lines = await search({ app: opened.app, cookie, q: itemCode });
    const parties = await search({ app: opened.app, cookie, q: supplier });
    const products = await search({ app: opened.app, cookie, q: barcode });
    expect(lines.json().lines).toEqual([expect.objectContaining({ kind: 'line', id: line.id })]);
    expect(parties.json().parties).toEqual([expect.objectContaining({ kind: 'party', displayName: supplier })]);
    expect(products.json().products.map((row: { barcodeRaw: string }) => row.barcodeRaw).sort()).toEqual([...channels].sort());
  } finally {
    await opened.close();
  }
});

it('记录搜索在五条预览之前优先匹配精确编码和别名，旧客户端仍收到原字段', async () => {
  const opened = await open();
  try {
    const cookie = await loginAs(opened.app, 'buyer');
    const order = aPurchaseOrder();
    await purchaseOrderRepository(opened.db).save(order);
    for (const code of ['M70-1', 'M70-2', 'M70-3', 'M70-4', 'M70-5', 'M70']) {
      await orderLineRepository(opened.db).save(anOrderLine({ id: orderLineId('line-' + (code === 'M70' ? 'z-' : 'a-') + code),
        purchaseOrderId: order.id, itemCodeRaw: code }));
    }
    const party = aParty({ displayName: '合成包装有限公司', isSupplier: true, isFactory: true });
    await partyRepository(opened.db).save(party);
    await aliasRepository(opened.db).save({ id: entityId('short-party-name'), createdAt: party.createdAt, updatedAt: party.updatedAt,
      rawName: '包材甲厂', normName: '包材甲厂', partyId: party.id, status: 'approved', firstSeenImportBatchId: null,
      seenCount: 1, reviewedBy: null, reviewedAt: null });
    const lineResult = await search({ app: opened.app, cookie, q: 'M70', records: true });
    expect(lineResult.json().lines).toHaveLength(5);
    expect(lineResult.json().lines[0].itemCodeRaw).toBe('M70');
    const company = { kind: 'party', id: party.id, displayName: party.displayName };
    const record = await search({ app: opened.app, cookie, q: '包材甲厂', records: true });
    expect(record.json().parties).toEqual([{ ...company, matchedAlias: '包材甲厂', isSupplier: true, isFactory: true, isOwnWarehouse: false }]);
    const legacy = await search({ app: opened.app, cookie, q: '包材甲厂' });
    expect(legacy.json().parties).toEqual([company]);
  } finally {
    await opened.close();
  }
});

async function open() {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  await seed(handle.exec);
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'dev-code', secret: '0123456789abcdef0123456789abcdef' }),
    register: (server) => { registerSearchRoutes(server, composeSearch({ db: handle.db })); },
  });
  return { db: handle.db, app, close: async () => { await app.close(); await handle.close(); } };
}

async function search({ app, cookie, q, records }: { readonly app: Awaited<ReturnType<typeof open>>['app']; readonly cookie: string; readonly q: string; readonly records?: boolean }) {
  const response = await app.inject({ method: 'GET', url: `/api/v1/search?q=${encodeURIComponent(q)}${records ? '&view=records' : ''}`, headers: { cookie } });
  expect(response.statusCode).toBe(200);
  return response;
}
