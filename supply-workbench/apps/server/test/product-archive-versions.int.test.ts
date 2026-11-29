import { createHash } from 'node:crypto';
import { CreateProductResponseSchema, ProductListSchema, ProductOverviewSchema, ProductVersionDetailSchema, ProductVersionListSchema, RestoreProductVersionResponseSchema } from '@sw/contracts';
import { createDb, migrate, productVersionRepository } from '@sw/persistence';
import { entityId, productId } from '@sw/domain';
import { expect, it } from 'vitest';
import { MIGRATIONS } from '../../../packages/persistence/src/migrate.js';
import { composeImports } from '../src/composition/imports.js';
import { BARCODE, CATALOG_ROUTE, CHANNEL, PNG, open, pack, result } from './helpers/product-workbook.js';

const PRODUCT = '/api/v1/products/workbook-channel';
const VERSIONS = `${PRODUCT}/versions`;
type Opened = Awaited<ReturnType<typeof open>>;

it('升级给已有档案保留一份基线，只纳入当时可见的内外包装', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle, MIGRATIONS.filter(({ id }) => id < '0034_product_archive_versions'));
    await handle.exec(`
      INSERT INTO products (id, sku_name, barcode_raw, barcode_base, filing_name, filing_no, product_line, net_content, case_pack, outer_size, field_sources, created_at, updated_at)
      VALUES ('migration-product', '合成品', '${CHANNEL}', '${BARCODE}', '备案名称', '备案号', '系列', '10g', '12盒', '1x2x3', '{}', now(), now());
      INSERT INTO product_images (id, product_id, slot, file_id, "order", source, hidden_at) VALUES
      ('open-inner', 'migration-product', 'inner', 'inner-bytes', 1, 'import', NULL),
      ('open-outer', 'migration-product', 'outer', 'outer-bytes', 2, 'import', NULL),
      ('hidden-outer', 'migration-product', 'outer', 'hidden-bytes', 0, 'import', now());
    `);
    await migrate(handle);
    const repo = productVersionRepository(handle.db);
    const id = productId('migration-product');
    const baseline = await repo.find({ productId: id, version: 1 });
    expect(baseline).toMatchObject({
      version: 1, source: 'baseline', actorName: null, restoredFrom: null,
      snapshot: { skuName: '合成品', barcodeRaw: CHANNEL, filingName: '备案名称', filingNo: '备案号', productLine: '系列', netContent: '10g', casePack: '12盒', outerSize: '1x2x3', images: [
        { id: 'open-inner', slot: 'inner', order: 1, fileId: 'inner-bytes' }, { id: 'open-outer', slot: 'outer', order: 2, fileId: 'outer-bytes' },
      ] },
    });
    await migrate(handle);
    expect((await repo.list({ productId: id, before: undefined })).items).toHaveLength(1);
    expect(await repo.find({ productId: id, version: 1 })).toEqual(baseline);
  } finally {
    await handle.close();
  }
});

it('手工建档、改字段、上传和显隐图片逐次生成档案版本，恢复不改写历史', async () => {
  const opened = await open();
  try {
    const create = await imageForm(opened, { url: '/api/v1/products', fields: {
      skuName: '版本合成品', barcodeRaw: `${BARCODE}-8`, filingName: '版本备案', filingNo: 'V-100',
      productLine: '合成系列', netContent: '100g', casePack: '12件', outerSize: '30cm',
    }, file: { field: 'outer', bytes: PNG } });
    expect(create.statusCode, create.body).toBe(201);
    const { id } = CreateProductResponseSchema.parse(create.json());
    const product = `/api/v1/products/${id}`;
    const versions = `${product}/versions`;
    const initial = await version(opened, `${versions}/1`);
    expect(initial).toMatchObject({
      source: 'manual', actorName: '审核人甲', version: 1, restoredFrom: null,
      snapshot: { skuName: '版本合成品', barcodeRaw: `${BARCODE}-8`, filingName: '版本备案', filingNo: 'V-100', productLine: '合成系列', netContent: '100g', casePack: '12件', outerSize: '30cm', images: [{ slot: 'outer', order: 0 }] },
    });
    expect(initial.snapshot.images).toEqual([{ id: expect.any(String), slot: 'outer', order: 0 }]);
    const outerId = initial.snapshot.images[0]?.id;
    const historical = `${versions}/1/images/${outerId}`;
    const readImage = (url: string) => opened.app.inject({ url, headers: { cookie: opened.manager } });
    const allowed = await readImage(historical);
    expect(allowed.statusCode, allowed.body).toBe(200);
    expect(allowed.headers).toMatchObject({ 'content-type': 'image/png', 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff' });
    expect(allowed.rawPayload).toEqual(PNG);
    expect((await opened.app.inject({ url: historical })).statusCode).toBe(401);
    const changed = { skuName: '改后的版本合成品', netContent: '200g' };
    expect((await patch(opened, { url: product, payload: changed })).statusCode).toBe(200);
    expect((await patch(opened, { url: product, payload: changed })).statusCode).toBe(200);
    expect(await version(opened, `${versions}/2`)).toMatchObject({ snapshot: { ...changed, images: initial.snapshot.images } });

    const addition = await imageForm(opened, { url: `${product}/images`, fields: { slot: 'inner' }, file: { field: 'file', bytes: PNG } });
    expect(addition.statusCode, addition.body).toBe(200);
    expect((await version(opened, `${versions}/3`)).snapshot.images).toHaveLength(2);
    const hide = await imageVisibility(opened, `${product}/images/${outerId}/hide`);
    expect(hide.statusCode, hide.body).toBe(200);
    expect((await version(opened, `${versions}/4`)).snapshot.images).toMatchObject([{ slot: 'inner' }]);
    expect(await version(opened, `${versions}/1`)).toEqual(initial);
    expect((await readImage(historical)).statusCode).toBe(404);
    const visibleAgain = await imageVisibility(opened, `${product}/images/${outerId}/unhide`);
    expect(visibleAgain.statusCode, visibleAgain.body).toBe(200);
    expect((await version(opened, `${versions}/5`)).snapshot.images).toHaveLength(2);
    expect((await readImage(historical)).rawPayload).toEqual(PNG);
    expect((await imageVisibility(opened, `${product}/images/${outerId}/hide`)).statusCode).toBe(200);

    for (const url of [`${versions}/6/images/${outerId}`, `${VERSIONS}/1/images/${outerId}`, historical]) {
      expect((await readImage(url)).statusCode).toBe(404);
    }
    expect((await readImage(`/files/${sha(PNG)}`)).rawPayload).toEqual(PNG);

    const denied = await restore(opened, { url: `${versions}/1`, expectedVersion: 6, cookie: opened.buyer });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { action: 'products.maintain' } } });
    expect((await restore(opened, { url: `${versions}/1`, expectedVersion: 6, cookie: '' })).statusCode).toBe(401);
    const stale = await restore(opened, { url: `${versions}/1`, expectedVersion: 5 });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: 'STATE_CONFLICT', details: { state: 'stale_product_version' } } });

    await opened.handle.exec(`CREATE FUNCTION reject_version_restore_audit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF NEW.action = 'product.version-restore' THEN RAISE EXCEPTION 'test restore audit failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER reject_version_restore_audit BEFORE INSERT ON audit_log FOR EACH ROW EXECUTE FUNCTION reject_version_restore_audit()`);
    expect((await restore(opened, { url: `${versions}/1`, expectedVersion: 6 })).statusCode).toBe(500);
    expect((await history(opened, versions)).items[0]?.version).toBe(6);
    expect(ProductOverviewSchema.parse(await opened.read(product))).toMatchObject({
      product: { skuName: { value: changed.skuName } }, images: expect.arrayContaining([{ id: outerId, slot: 'outer', fileId: sha(PNG), source: 'upload', hidden: true }]),
    });
    await opened.handle.exec('DROP TRIGGER reject_version_restore_audit ON audit_log');

    const restored = await restore(opened, { url: `${versions}/1`, expectedVersion: 6 });
    expect(restored.statusCode, restored.body).toBe(200);
    expect(RestoreProductVersionResponseSchema.parse(restored.json())).toEqual({ version: 7 });
    expect((await restore(opened, { url: `${versions}/1`, expectedVersion: 7 })).json()).toEqual({ version: 7 });
    expect((await readImage(historical)).rawPayload).toEqual(PNG);

    const latest = await version(opened, `${versions}/7`);
    expect(latest).toMatchObject({ source: 'restore', actorName: '审核人甲', restoredFrom: 1, snapshot: initial.snapshot });
    expect(await version(opened, `${versions}/1`)).toEqual(initial);
    const live = ProductOverviewSchema.parse(await opened.read(product));
    expect(live.product.skuName).toMatchObject({ value: '版本合成品', provenance: { kind: 'manual' } });
    expect(live.images).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: outerId, hidden: false }), expect.objectContaining({ slot: 'inner', hidden: true }),
    ]));
    expect((await history(opened, versions)).items.map(({ version: n }) => n)).toEqual([7, 6, 5, 4, 3, 2, 1]);
    expect((await history(opened, `${versions}?before=4`)).items.map(({ version: n }) => n)).toEqual([3, 2, 1]);
    expect(await history(opened, `${versions}?before=1`)).toEqual({ items: [], nextBefore: null });
  } finally {
    await opened.close();
  }
});

it('Excel 新建及编辑只在确认时记一次，阻止、重试和无变化的导入不生成版本', async () => {
  const opened = await open();
  try {
    const created = result(await opened.uploadResponse(pack([['Excel 新品', `${BARCODE}-9`, '', '', '12g']], { image: true }), { url: CATALOG_ROUTE }));
    const catalogCommit = () => opened.app.inject({ method: 'POST', url: `${CATALOG_ROUTE}/${created.id}/commit`, headers: { cookie: opened.buyer } });
    const receipt = result(await catalogCommit());
    expect(receipt.status).toBe('committed');
    const path = `/api/v1/products/${encodeURIComponent(receipt.products[0]?.id ?? '')}/versions`;
    const firstVersion = await version(opened, `${path}/1`);
    expect(firstVersion).toMatchObject({ source: 'excel', actorName: '采购甲', snapshot: { netContent: '12g', images: [{ slot: 'outer' }] } });
    const firstImage = encodeURIComponent(firstVersion.snapshot.images[0]?.id ?? '');
    const imagePath = `${path}/1/images/${firstImage}`;
    const read = (url: string) => opened.app.inject({ url, headers: { cookie: opened.manager } });
    const storedImage = await read(imagePath);
    expect(storedImage.statusCode, storedImage.body).toBe(200);
    expect(storedImage.rawPayload).toEqual(PNG);
    expect((await opened.app.inject({ url: imagePath })).statusCode).toBe(401);
    expect((await read(`${VERSIONS}/1/images/${firstImage}`)).statusCode).toBe(404);
    expect((await read(`${path}/2/images/${firstImage}`)).statusCode).toBe(404);
    expect((await read(`${imagePath}/extra`)).statusCode).toBe(404);
    expect((await read(`${imagePath}%2Fextra`)).statusCode).toBe(404);
    expect(result(await catalogCommit())).toEqual(receipt);
    expect((await history(opened, path)).items).toHaveLength(1);

    const blocked = await opened.upload(pack([['', CHANNEL, '甲', '乙']]));
    expect(blocked.status).toBe('blocked');
    expect((await opened.commitResponse(blocked.id)).statusCode).toBe(409);
    const bytes = pack([['', CHANNEL, '', '', '40g']], { replacement: true, image: true });
    const preview = await opened.upload(bytes);
    expect(preview.status).toBe('ready');
    expect((await history(opened, VERSIONS)).items.map(({ source }) => source)).toEqual(['baseline']);
    expect((await opened.commit(preview.id)).status).toBe('committed');
    expect((await opened.commit(preview.id)).status).toBe('committed');
    expect((await opened.upload(bytes)).status).toBe('unchanged');
    const added = await version(opened, `${VERSIONS}/2`);
    expect(added).toMatchObject({ source: 'excel', actorName: '采购甲', snapshot: { netContent: '40g', images: [{ slot: 'outer' }] } });
    expect((await history(opened, VERSIONS)).items).toHaveLength(2);

    const imageId = added.snapshot.images[0]?.id;
    const readImage = () => opened.app.inject({ url: `${VERSIONS}/2/images/${imageId}`, headers: { cookie: opened.manager } });
    const image = await readImage();
    expect(image.statusCode, image.body).toBe(200);
    expect(image.rawPayload).toEqual(Buffer.concat([PNG, Buffer.from([0])]));
    const hidden = await opened.upload(pack([['', CHANNEL, '', '', '', '', '隐藏']]));
    expect((await opened.commit(hidden.id)).status).toBe('committed');
    expect((await readImage()).statusCode).toBe(404);
    expect((await opened.app.inject({ url: `/files/${sha(image.rawPayload)}`, headers: { cookie: opened.manager } })).statusCode).toBe(404);
    expect((await restore(opened, { url: `${VERSIONS}/2`, expectedVersion: 3 })).json()).toEqual({ version: 4 });
    expect((await version(opened, `${VERSIONS}/4`)).snapshot).toEqual(added.snapshot);
    expect((await readImage()).rawPayload).toEqual(image.rawPayload);
  } finally {
    await opened.close();
  }
});

it('同一产品并发恢复与并发手工修改使用当前版本串行提交', async () => {
  const url = process.env.SW_PG_URL;
  const opened = await open(url === undefined ? undefined : await createDb({ driver: 'pg', url }));
  try {
    expect((await patch(opened, { url: PRODUCT, payload: { netContent: '10g' } })).statusCode).toBe(200);
    const request = { url: `${VERSIONS}/1`, expectedVersion: 2 };
    const responses = await Promise.all([restore(opened, request), restore(opened, request)]);
    expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect((await history(opened, VERSIONS)).items.map(({ source }) => source)).toEqual(['restore', 'manual', 'baseline']);
    const writes = await Promise.all([patch(opened, { url: PRODUCT, payload: { netContent: '20g' } }), patch(opened, { url: PRODUCT, payload: { outerSize: '10cm' } })]);
    expect(writes.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
    expect(await version(opened, `${VERSIONS}/5`)).toMatchObject({ snapshot: { netContent: '20g', outerSize: '10cm' } });
  } finally {
    await opened.close();
  }
});

it('通用导入中心创建和重导同一档案时记录导入来源，联系人变化不生成档案版本', async () => {
  const opened = await open();
  try {
    const api = composeImports({ db: opened.handle.db, uploadDir: opened.uploadDir, timeZone: 'Asia/Shanghai' });
    const actor = { id: entityId('0199f0a0-0000-7000-8000-000000000002'), name: '采购甲', roles: ['buyer'] as const };
    const barcode = '2000000003023';
    async function importLegacy(skuName: string, contact: string) {
      const bytes = new TextEncoder().encode(`备案名称,备案号,SKU名称,产品条码,净含量,内包装图片,外包装图片,箱规,外包装尺寸（长*宽*高）（单位：mm）,项目对接人\n备案名,备号,${skuName},${barcode},40g,,,10件,10x20x30,${contact}\n`);
      const file = await opened.files.put({ bytes, originalName: 'legacy.csv', mime: 'text/csv' });
      const { importBatchId } = await api.start({ fileId: entityId(file.sha256), template: 'product-archive-v1' }, actor);
      await api.commit(importBatchId, actor);
    }
    await importLegacy('旧版导入', '旧联系人');
    const list = await opened.read(`/api/v1/products?q=${barcode}`);
    const id = ProductListSchema.parse(list).items[0]?.id;
    if (id === undefined) throw new Error('旧版导入缺少档案');
    const url = `/api/v1/products/${encodeURIComponent(id)}/versions`;
    expect(await version(opened, `${url}/1`)).toMatchObject({ source: 'import', actorName: actor.name, snapshot: { skuName: '旧版导入' } });
    await importLegacy('重导档案', '新联系人');
    expect(await version(opened, `${url}/2`)).toMatchObject({ source: 'import', actorName: actor.name, snapshot: { skuName: '重导档案' } });
    await importLegacy('重导档案', '第三联系人');
    expect((await history(opened, url)).items.map(({ version: n }) => n)).toEqual([2, 1]);
  } finally {
    await opened.close();
  }
});

async function version(opened: Opened, url: string) {
  const response = await opened.app.inject({ url, headers: { cookie: opened.buyer } });
  expect(response.statusCode, response.body).toBe(200);
  return ProductVersionDetailSchema.parse(response.json());
}

async function history(opened: Opened, url: string) {
  const response = await opened.app.inject({ url, headers: { cookie: opened.manager } });
  expect(response.statusCode, response.body).toBe(200);
  return ProductVersionListSchema.parse(response.json());
}

function patch(opened: Opened, { url, payload }: { readonly url: string; readonly payload: Readonly<Record<string, string>> }) {
  return opened.app.inject({ method: 'PATCH', url, headers: { cookie: opened.reviewer }, payload });
}

function restore(opened: Opened, { url, expectedVersion, cookie = opened.reviewer }: { readonly url: string; readonly expectedVersion: number; readonly cookie?: string }) {
  return opened.app.inject({ method: 'POST', url: `${url}/restore`, headers: { cookie }, payload: { expectedVersion } });
}

function imageVisibility(opened: Opened, url: string) {
  return opened.app.inject({ method: 'POST', url, headers: { cookie: opened.reviewer }, payload: { reason: '调整包装' } });
}

async function imageForm(opened: Opened, { url, fields, file }: {
  readonly url: string; readonly fields: Readonly<Record<string, string>>; readonly file: { readonly field: string; readonly bytes: Buffer };
}) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.set(name, value);
  form.set(file.field, new Blob([new Uint8Array(file.bytes)], { type: 'image/png' }), 'product.png');
  const body = new Response(form);
  return opened.app.inject({ method: 'POST', url, headers: { cookie: opened.reviewer, 'content-type': body.headers.get('content-type') ?? '' }, payload: Buffer.from(await body.arrayBuffer()) });
}

function sha(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
