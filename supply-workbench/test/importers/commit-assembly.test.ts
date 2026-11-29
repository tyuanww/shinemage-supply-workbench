import { expect, it } from 'vitest';
import { makeIdempotentImportCommand, type ImportMutationClaim } from '../../packages/application/src/imports/use-cases/run-idempotent-command.js';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';

const command = { route: 'commit', resourceId: 'batch-1', actorId: 'actor-1', payload: { expectedRevision: 2 } };

it('空白幂等键直接执行，不声明', async () => {
  let claimCount = 0;
  const run = makeIdempotentImportCommand({
    claim: async () => {
      claimCount += 1;
      return { kind: 'busy' };
    },
    release: async () => undefined,
  });
  const result = await run({ ...command, key: '  ', run: async () => ({ importBatchId: 'batch-1' }) });
  expect(result).toEqual({ importBatchId: 'batch-1' });
  expect(claimCount).toBe(0);
});

it('回放返回原结果，不再执行', async () => {
  let hasRun = false;
  const run = runner(async () => ({ kind: 'replay', result: { importBatchId: 'stored' } }));
  const result = await run.command({ ...command, key: 'k-1', run: async () => {
    hasRun = true;
    return { importBatchId: 'fresh' };
  } });
  expect(result).toEqual({ importBatchId: 'stored' });
  expect(hasRun).toBe(false);
});

it('载荷冲突和占用中都拒绝执行', async () => {
  await expect(runner(async () => ({ kind: 'payload_conflict' })).command({ ...command, key: 'k-1', run: async () => ({ importBatchId: 'batch-1' }) })).rejects.toMatchObject({ details: { state: 'idempotency payload' } });
  await expect(runner(async () => ({ kind: 'busy' })).command({ ...command, key: 'k-1', run: async () => ({ importBatchId: 'batch-1' }) })).rejects.toBeInstanceOf(StateConflictError);
});

it('将占用令牌传给事务执行器，失败才释放该次占用', async () => {
  const success = runner(async () => ({ kind: 'claimed', id: 'claim-1' }));
  await expect(success.command({ ...command, key: 'k-1', run: async (claimId) => {
    expect(claimId).toBe('claim-1');
    return { importBatchId: 'batch-1' };
  } })).resolves.toEqual({ importBatchId: 'batch-1' });
  expect(success.released).toEqual([]);

  const failure = runner(async () => ({ kind: 'claimed', id: 'claim-2' }));
  await expect(failure.command({ ...command, key: 'k-1', run: async (claimId) => {
    expect(claimId).toBe('claim-2');
    throw new Error('原子事务失败');
  } })).rejects.toThrow('原子事务失败');
  expect(failure.released).toEqual(['claim-2']);
});

function runner(claim: () => Promise<ImportMutationClaim>) {
  const released: string[] = [];
  return {
    released,
    command: makeIdempotentImportCommand({
      claim,
      release: async (id) => {
        released.push(id);
      },
    }),
  };
}
