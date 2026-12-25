import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { productId } from '../../packages/domain/src/index.js';
import { createDb, migrate, productVersionRepository } from '../../packages/persistence/src/index.js';
import { settled } from './factory-demand-generation-fixture.js';

const url = process.env.SW_PG_URL;

it.skipIf(!url)('并发补图在等待先前的产品写入后，把两张图和最新品名一起记入历史', async () => {
  if (!url) throw new Error('需要 SW_PG_URL');
  const handle = await createDb({ driver: 'pg', url });
  const id = productId(randomUUID());
  const image = (slot: 'inner' | 'outer') => `insert into product_images (id, product_id, slot, file_id, "order", source)
    values ('${id}-${slot}', '${id}', '${slot}', 'file-${slot}', 1, 'manual')`;
  try {
    await migrate(handle);
    const pool = handle.db.$client;
    if (!('connect' in pool)) throw new Error('需要 PostgreSQL 连接池');
    const second = await pool.connect();
    try {
      await second.query(`insert into products (id, created_at, updated_at, barcode_raw, barcode_base, sku_name, field_sources)
        values ($1, now(), now(), $1, $1, '初始品名', '{}')`, [id]);
      const { rows } = await second.query<{ pid: number }>('select pg_backend_pid() as pid');
      const peer = rows[0]?.pid;
      if (peer === undefined) throw new Error('缺少第二个连接的进程编号');
      const pending = await handle.db.transaction(async (first) => {
        await first.execute(`update products set sku_name = '最终品名' where id = '${id}'`);
        await first.execute(image('inner'));
        const incoming = settled(second.query(image('outer')));
        await expect.poll(async () => {
          const result = await first.execute<{ blocked: boolean }>(
            `select pg_backend_pid() = any(pg_blocking_pids(${peer})) as blocked`,
          );
          return result.rows[0]?.blocked;
        }, { timeout: 5000 }).toBe(true);
        return incoming;
      });
      await pending.result;
      const versions = productVersionRepository(handle.db);
      const inner = { slot: 'inner', fileId: 'file-inner' };
      const outer = { slot: 'outer', fileId: 'file-outer' };
      expect(await versions.latestVersion(id)).toBe(3);
      expect(await versions.find({ productId: id, version: 1 })).toMatchObject({ snapshot: { skuName: '初始品名', images: [] } });
      expect(await versions.find({ productId: id, version: 2 })).toMatchObject({ snapshot: { skuName: '最终品名', images: [inner] } });
      expect(await versions.find({ productId: id, version: 3 })).toMatchObject({ snapshot: { skuName: '最终品名', images: [inner, outer] } });
    } finally {
      try {
        await second.query(`delete from product_images where product_id = '${id}'; delete from products where id = '${id}'`);
      } finally {
        second.release();
      }
    }
  } finally {
    await handle.close();
  }
}, 15000);
