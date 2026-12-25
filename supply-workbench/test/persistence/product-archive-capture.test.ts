import { afterAll, beforeAll, expect, it } from 'vitest';
import { productId } from '../../packages/domain/src/index.js';
import { createDb, migrate, productVersionRepository } from '../../packages/persistence/src/index.js';

let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle);
});

afterAll(async () => {
  await handle.close();
});

it('直接写入按提交时的字段与图片记录版本，图片换归属时记录双方', async () => {
  const session = await handle.session();
  try {
    await session.exec(`
      BEGIN;
      INSERT INTO products (id, created_at, updated_at, barcode_raw, barcode_base, sku_name, field_sources)
      VALUES
        ('capture-left', now(), now(), 'capture-left', 'capture-left', '原始名称', '{}'),
        ('capture-right', now(), now(), 'capture-right', 'capture-right', '目标产品', '{}');
      INSERT INTO product_images (id, product_id, slot, file_id, "order", source)
      VALUES ('capture-image', 'capture-left', 'outer', '原始图片', 1, 'upload');
      UPDATE product_images SET file_id = '最后一张图片' WHERE id = 'capture-image';
      UPDATE products SET sku_name = '最终名称' WHERE id = 'capture-left';
      SAVEPOINT discard_changes;
      UPDATE product_images SET product_id = 'capture-right' WHERE id = 'capture-image';
      ROLLBACK TO SAVEPOINT discard_changes;
    `);
    const { rows } = await handle.db.execute(`
      SELECT count(*)::int AS count FROM product_archive_versions WHERE product_id IN ('capture-left', 'capture-right')
    `);
    expect(rows).toEqual([{ count: 0 }]);
    await session.exec('COMMIT');
  } finally {
    await session.exec('ROLLBACK');
    session.release();
  }

  const repo = productVersionRepository(handle.db);
  const left = productId('capture-left');
  const right = productId('capture-right');
  const original = await repo.find({ productId: left, version: 1 });
  const picture = { id: 'capture-image', slot: 'outer', fileId: '最后一张图片', order: 1 };
  expect(original).toMatchObject({ source: 'baseline', snapshot: { skuName: '最终名称', images: [picture] } });
  expect(await repo.find({ productId: right, version: 1 })).toMatchObject({ source: 'baseline', snapshot: { images: [] } });

  await handle.exec(`
    BEGIN;
    UPDATE products SET sku_name = '临时名称' WHERE id = 'capture-left';
    UPDATE products SET sku_name = '最终名称', updated_at = now() WHERE id = 'capture-left';
    UPDATE product_images SET hidden_reason = '只改元数据' WHERE id = 'capture-image';
    COMMIT;
  `);
  expect(await repo.latestVersion(left)).toBe(1);

  await handle.exec(`
    UPDATE product_images SET product_id = 'capture-right', id = 'capture-image-renamed'
    WHERE id = 'capture-image';
  `);
  expect(await repo.find({ productId: left, version: 2 })).toMatchObject({ source: 'manual', snapshot: { images: [] } });
  expect(await repo.find({ productId: right, version: 2 })).toMatchObject({
    source: 'manual', snapshot: { images: [{ ...picture, id: 'capture-image-renamed' }] },
  });

  await handle.exec(`DELETE FROM product_images WHERE id = 'capture-image-renamed'`);
  expect(await repo.find({ productId: right, version: 3 })).toMatchObject({ source: 'manual', snapshot: { images: [] } });
  await handle.exec(`DELETE FROM products WHERE id = 'capture-right'`);
  expect(await repo.latestVersion(right)).toBeUndefined();
  expect(await repo.find({ productId: left, version: 1 })).toEqual(original);
});

it('切换为立即检查后，仍保留事务内第一份实际写入的版本', async () => {
  const id = productId('capture-immediate');
  const repo = productVersionRepository(handle.db);
  const session = await handle.session();
  try {
    await session.exec(`
      BEGIN;
      INSERT INTO products (id, created_at, updated_at, barcode_raw, barcode_base, sku_name, field_sources)
      VALUES ('capture-immediate', now(), now(), 'capture-immediate', 'capture-immediate', '初次检查', '{}');
      SAVEPOINT discard_capture;
      SET CONSTRAINTS ALL IMMEDIATE;
    `);
    expect(await repo.find({ productId: id, version: 1 })).toMatchObject({ snapshot: { skuName: '初次检查' } });
    await session.exec(`
      ROLLBACK TO SAVEPOINT discard_capture;
      UPDATE products SET sku_name = '重新检查' WHERE id = 'capture-immediate';
      SET CONSTRAINTS ALL IMMEDIATE;
    `);
    expect(await repo.find({ productId: id, version: 1 })).toMatchObject({ snapshot: { skuName: '重新检查' } });
    await session.exec(`
      UPDATE products SET sku_name = '之后改名' WHERE id = 'capture-immediate';
      COMMIT;
    `);
    expect(await repo.latestVersion(id)).toBe(1);
    expect(await repo.find({ productId: id, version: 1 })).toMatchObject({ snapshot: { skuName: '重新检查' } });
  } finally {
    await session.exec('ROLLBACK');
    session.release();
  }
});
