import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { assertDatabaseReady, createDb, migrate } from '../../packages/persistence/src/index.js';

const source = readFileSync(new URL('../../apps/server/src/main.ts', import.meta.url), 'utf8');

it('应用在注册调度和监听 HTTP 前核对迁移，启动过程不运行 migrate 或 seed', () => {
  const body = mainBody(source);
  expect(body).not.toContain('migrate(');
  expect(body).not.toContain('seed(');
  const migrationCheck = body.indexOf('await assertDatabaseReady(');
  expect(migrationCheck).toBeGreaterThan(-1);
  expect(body.indexOf('await startBoss(')).toBeGreaterThan(migrationCheck);
  expect(body.indexOf('await app.listen(')).toBeGreaterThan(migrationCheck);
});

it('未迁移的数据库拒绝启动且不创建迁移记录', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await expect(assertDatabaseReady(handle.exec)).rejects.toThrow('无法读取数据库迁移记录');
    const result = await handle.exec(`select to_regclass('public.schema_migrations') as name`);
    expect(relationName(result)).toBeNull();
  } finally {
    await handle.close();
  }
});

it('完整迁移允许启动，有未知迁移时拒绝启动', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle);
    await expect(assertDatabaseReady(handle.exec)).resolves.toBeUndefined();
    await handle.exec("insert into schema_migrations (id) values ('9999_future')");
    await expect(assertDatabaseReady(handle.exec)).rejects.toThrow('数据库迁移集合与应用版本不匹配');
  } finally {
    await handle.close();
  }
});

function relationName(result: unknown): string | null {
  const candidate = Array.isArray(result) ? result[0] : result;
  if (typeof candidate !== 'object' || candidate === null || !('rows' in candidate) || !Array.isArray(candidate.rows)) return null;
  const row = candidate.rows[0];
  if (typeof row !== 'object' || row === null || !('name' in row)) return null;
  return typeof row.name === 'string' ? row.name : null;
}

function mainBody(text: string): string {
  const start = text.indexOf('export async function main');
  const next = text.indexOf('\nfunction ', start);
  return text.slice(start, next);
}
