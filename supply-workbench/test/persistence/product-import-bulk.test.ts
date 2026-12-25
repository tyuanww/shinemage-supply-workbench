import { afterAll, beforeAll, expect, it } from 'vitest';
import { entityId, productId, productImageId, type ImportBatch } from '../../packages/domain/src/index.js';
import {
  auditRepository, createDb, importBatchRepository, migrate, productContactRepository, productImageRepository,
  productRepository, productVersionRepository,
} from '../../packages/persistence/src/index.js';
import { actor, at, commitWith, preview, previewRow } from './bulk-import-fixture.js';

let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it('跨块重复条码回填同一产品，按行序保留联系人与被替换的图片', async () => {
  const imports = importBatchRepository(handle.db);
  const batch = preview('product-bulk', { template: 'product-archive-v1', fileMeta: { images: [
    { rowNo: 2, slot: 'inner', sha256: 'first-img' },
    { rowNo: 503, slot: 'inner', sha256: 'second-img' },
    { rowNo: 503, slot: 'inner', sha256: 'third-img' },
    { rowNo: 503, slot: 'outer', sha256: 'fourth-img' },
  ] } });
  const rows = Array.from({ length: 501 }, (_, i) => productRow(batch, { rowNo: i + 2, barcode: `bulk-${i}`, name: `合成产品${i}`, contact: `合成联系人${i}` }));
  rows.push(productRow(batch, { rowNo: 503, barcode: 'bulk-0', name: '最后一行商品名', contact: null }));
  await imports.save(batch);
  await imports.saveRows(rows);
  await handle.exec(`
    create table product_insert_counts (size integer not null);
    create function count_product_inserts() returns trigger language plpgsql as $$
    begin
      insert into product_insert_counts select count(*) from inserted_products;
      return null;
    end $$;
    create trigger count_product_inserts after insert on products
      referencing new table as inserted_products for each statement execute function count_product_inserts();
  `);
  try {
    await commitWith(handle.db)(batch);
  } finally {
    await handle.exec('drop trigger count_product_inserts on products');
  }

  expect((await handle.db.execute<{ size: number }>('select size from product_insert_counts order by size')).rows).toEqual([{ size: 1 }, { size: 500 }]);
  const saved = await imports.listRows(batch.id);
  const targetId = productId(`${batch.id}:2:product`);
  expect(saved).toHaveLength(502);
  expect(saved[0]).toMatchObject({ action: 'create', targetId });
  expect(saved[500]).toMatchObject({ action: 'create', targetId: `${batch.id}:502:product` });
  expect(saved[501]).toMatchObject({ action: 'update', targetId });
  expect(await productRepository(handle.db).findByBarcode?.('bulk-0')).toMatchObject({ id: targetId, skuName: '最后一行商品名' });
  expect(await productContactRepository(handle.db).listByProduct(targetId)).toMatchObject([{ role: 'product_info', nameRaw: '合成联系人0', source: 'import' }]);
  expect(await productImageRepository(handle.db).listByProduct(targetId)).toEqual(expect.arrayContaining([
    expect.objectContaining({ fileId: 'first-img', hiddenAt: at, hiddenReason: '再次导入替换' }),
    expect.objectContaining({ fileId: 'second-img', slot: 'inner', order: 0, hiddenAt: null }),
    expect.objectContaining({ fileId: 'third-img', slot: 'inner', order: 1, hiddenAt: null }),
    expect.objectContaining({ fileId: 'fourth-img', slot: 'outer', order: 0, hiddenAt: null }),
  ]));
  const versions = await productVersionRepository(handle.db).list({ productId: targetId, before: undefined });
  expect(versions.items).toMatchObject([{ version: 1, source: 'import' }]);
});

it('重导审计失败回滚产品资料、联系人、图片和行结果，重试保留手工字段与上传图片', async () => {
  const imports = importBatchRepository(handle.db);
  const products = productRepository(handle.db);
  const contacts = productContactRepository(handle.db);
  const pictures = productImageRepository(handle.db);
  const versions = productVersionRepository(handle.db);
  const commit = commitWith(handle.db);
  const original = preview('product-original', { template: 'product-archive-v1', fileMeta: {
    images: [
      { rowNo: 2, slot: 'inner', sha256: 'reimport-hidden' },
      { rowNo: 2, slot: 'outer', sha256: 'reimport-old' },
    ],
  } });
  await imports.save(original);
  await imports.saveRows([
    productRow(original, { rowNo: 2, barcode: 'reimport-a', name: '旧档案 A', contact: '旧联系人 A' }),
    productRow(original, { rowNo: 3, barcode: 'reimport-b', name: '旧档案 B', contact: '旧联系人 B' }),
  ]);
  await commit(original);

  const id = productId(`${original.id}:2:product`);
  const current = await products.get(id);
  await products.save({ ...current, skuName: '手工商品名', fieldSources: { skuName: 'workbench' } });
  await contacts.replaceRole({ productId: id, role: 'quality', people: [{
    productId: id, role: 'quality', source: 'workbench', userId: null, nameRaw: '手工质检联系人', note: '保留',
    updatedAt: at, updatedBy: actor.id,
  }] });
  const storedHidden = await pictures.get(productImageId({ productId: id, slot: 'inner', sha256: 'reimport-hidden' }));
  await pictures.save({ ...storedHidden, hiddenAt: at, hiddenBy: actor.id, hiddenReason: '手工隐藏' });
  await pictures.save({
    id: productImageId({ productId: id, slot: 'outer', sha256: 'manual-upload' }), productId: id, fileId: entityId('manual-upload'),
    slot: 'outer', order: 0, source: 'upload', importBatchId: null, uploadedBy: actor.id,
    hiddenAt: null, hiddenBy: null, hiddenReason: null,
  });
  const before = {
    product: await products.get(id), contacts: await contacts.listByProduct(id), images: await pictures.listByProduct(id),
    versions: await versions.list({ productId: id, before: undefined }),
  };

  const next = preview('product-reimport', { template: 'product-archive-v1', fileMeta: { images: [
    { rowNo: 2, slot: 'inner', sha256: 'reimport-hidden' },
    { rowNo: 2, slot: 'outer', sha256: 'reimport-new' },
  ] } });
  const rows = [
    productRow(next, { rowNo: 2, barcode: 'reimport-a', name: '来源名称 A', contact: '新联系人 A' }),
    productRow(next, { rowNo: 3, barcode: 'reimport-b', name: '新档案 B', contact: '新联系人 B' }),
    productRow(next, { rowNo: 4, barcode: 'reimport-b', name: '最后一行档案 B', contact: null }),
    { ...productRow(next, { rowNo: 5, barcode: 'never-saved', name: '用户已跳过', contact: null }), action: 'skip' as const },
  ];
  await imports.save(next);
  await imports.saveRows(rows);
  await handle.exec("alter table audit_log add constraint deny_product_commit check (entity_id <> 'product-reimport')");
  await expect(commit(next)).rejects.toMatchObject({ cause: { constraint: 'deny_product_commit' } });
  expect(await products.get(id)).toEqual(before.product);
  expect(await contacts.listByProduct(id)).toEqual(before.contacts);
  expect(await pictures.listByProduct(id)).toEqual(before.images);
  expect(await versions.list({ productId: id, before: undefined })).toEqual(before.versions);
  expect(await imports.listRows(next.id)).toEqual(rows);
  expect(await imports.get(next.id)).toMatchObject({ status: 'parsed', revision: 1 });
  await handle.exec('alter table audit_log drop constraint deny_product_commit');

  await commit(next);
  const [rowA, rowB, repeatedB, skipped] = await imports.listRows(next.id);
  const idB = productId(`${original.id}:3:product`);
  expect(rowA).toMatchObject({ action: 'update', targetId: id, issues: [{ code: 'PRODUCT_FIELD_KEPT', column: 'skuName' }] });
  expect(rowB).toMatchObject({ action: 'update', targetId: idB });
  expect(repeatedB).toMatchObject({ action: 'update', targetId: idB });
  expect(await products.find(idB)).toMatchObject({ skuName: '最后一行档案 B' });
  expect(await contacts.listByProduct(idB)).toMatchObject([{ nameRaw: '新联系人 B' }]);
  expect(skipped).toEqual(rows[3]);
  expect(await products.findByBarcode?.('never-saved')).toBeUndefined();
  expect(await products.get(id)).toMatchObject({ skuName: '手工商品名', fieldSources: { skuName: 'workbench' } });
  expect(await contacts.listByProduct(id)).toEqual(expect.arrayContaining([
    expect.objectContaining({ role: 'product_info', nameRaw: '新联系人 A' }),
    expect.objectContaining({ role: 'quality', nameRaw: '手工质检联系人', note: '保留' }),
  ]));
  expect(await pictures.listByProduct(id)).toEqual(expect.arrayContaining([
    expect.objectContaining({ fileId: 'reimport-hidden', hiddenAt: at }),
    expect.objectContaining({ fileId: 'manual-upload', hiddenAt: null, source: 'upload' }),
    expect.objectContaining({ fileId: 'reimport-old', hiddenAt: at, hiddenBy: actor.id, hiddenReason: '再次导入替换' }),
    expect.objectContaining({ fileId: 'reimport-new', hiddenAt: null, importBatchId: next.id }),
  ]));
  expect((await versions.list({ productId: id, before: undefined })).items[0]).toMatchObject({ source: 'import' });
  expect(await auditRepository(handle.db).hasEntry?.({ actorUserId: actor.id, action: 'import.commit', entity: '导入批次', entityId: next.id })).toBe(true);
});

function productRow(batch: ImportBatch, { rowNo, barcode, name, contact }: {
  readonly rowNo: number;
  readonly barcode: string;
  readonly name: string;
  readonly contact: string | null;
}) {
  const cell = (value: string | null) => ({ raw: value, value });
  return previewRow(batch, { rowNo, sheetName: '样品档案', parsed: {
    filingName: cell('合成备案'), filingNo: cell(null), skuName: cell(name), barcodeRaw: cell(barcode),
    netContent: cell('25g'), casePack: cell(null), outerSize: cell(null), contactNameRaw: cell(contact),
  } });
}
