import { expect, it } from 'vitest';
import { createShutdown } from '../../apps/server/src/system/shutdown.js';

it('关闭失败后仍释放其他资源，每项只释放一次', async () => {
  const shutdown = createShutdown();
  const closed: string[] = [];
  const failure = new Error('HTTP close failed');
  shutdown.defer(() => { closed.push('database'); });
  shutdown.defer(async () => { closed.push('jobs'); });
  shutdown.defer(() => {
    closed.push('http');
    throw failure;
  });

  const outcomes = await Promise.allSettled([shutdown.stop(), shutdown.stop()]);
  expect(closed).toEqual(['http', 'jobs', 'database']);
  expect(outcomes).toEqual([
    { status: 'rejected', reason: expect.objectContaining({ errors: [failure] }) },
    { status: 'rejected', reason: expect.objectContaining({ errors: [failure] }) },
  ]);
});
