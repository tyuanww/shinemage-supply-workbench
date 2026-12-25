import { vi } from 'vitest';
import type { AppHandle } from '../../packages/persistence/src/index.js';

type Reader = { query(config: { text: string }, values: unknown[]): Promise<unknown> };

// 让写连接在首次相关 SELECT 返回后提交，同时约束并发发出的下一条读取，不靠定时等待。
export function interleave(db: AppHandle['db'], input: { table: string; write: () => Promise<unknown> }) {
  const pool = db.$client;
  if (!('connect' in pool)) throw new Error('需要 PostgreSQL');
  let committed: Promise<unknown> | undefined;
  function observe(reader: Reader) {
    const query = reader.query.bind(reader);
    vi.spyOn(reader, 'query').mockImplementation((...args) => {
      const [config] = args;
      if (args.length !== 2 || !config.text?.includes(`from "${input.table}"`)) return query(...args);
      if (committed !== undefined) return committed.then(() => query(...args));
      const first = query(...args);
      committed = first.then(input.write);
      return committed.then(() => first);
    });
  }
  observe(pool);
  pool.on('connect', observe);
  return () => committed !== undefined;
}
