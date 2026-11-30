import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { expect, it } from 'vitest';
import { composeImports } from '../../apps/server/src/composition/imports.js';
import { DetectResponseSchema } from '../../packages/contracts/src/index.js';
import { entityId } from '../../packages/domain/src/index.js';
import { countAudit } from '../../packages/persistence/src/repositories/audit-log.js';
import { aUser } from '../../packages/testkit/src/index.js';
import { claimCommand, completeCommand, createDb, importBatchRepository, lockCommand, migrate, releaseCommand } from '../../packages/persistence/src/index.js';

it('持久化幂等键在进程重建后仍可回放，并拒绝载荷漂移', async () => {
  const handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
  const input = { db: handle.db, actorId: 'actor-1', route: 'commit', resourceId: 'batch-1', key: 'k-1', payload: { expectedRevision: 2 }, at: '2026-10-12T00:00:00.000Z' };
  const first = await claimCommand(input);
  expect(first.kind).toBe('claimed');
  if (first.kind !== 'claimed') throw new Error('第一次声明没有成功');
  await completeCommand({ db: handle.db, id: first.id, result: { importBatchId: 'batch-1' }, at: '2026-10-12T00:00:01.000Z' });
  const replay = await claimCommand(input);
  expect(replay).toEqual({ kind: 'replay', result: { importBatchId: 'batch-1' } });
  const drift = await claimCommand({ ...input, payload: { expectedRevision: 3 } });
  expect(drift.kind).toBe('payload_conflict');
  await handle.close();
});


it('过期占用接管后，旧令牌不能写回或删除新的占用', async () => {
  const handle = await createDb({ driver: 'pglite' });
  try {
    await migrate(handle.exec);
    const input = { db: handle.db, actorId: 'actor-1', route: 'commit', resourceId: 'batch-1', key: 'k-1', payload: {}, at: '2026-10-12T00:00:00.000Z' };
    const first = await claimCommand(input);
    const at = '2026-10-12T00:16:00.000Z';
    const second = await claimCommand({ ...input, at });
    if (first.kind !== 'claimed' || second.kind !== 'claimed') throw new Error('未取得两次占用');
    expect(first.id).not.toBe(second.id);
    await expect(lockCommand(handle.db, first.id)).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await expect(completeCommand({ db: handle.db, id: first.id, at, result: { importBatchId: 'stale' } })).rejects.toMatchObject({ code: 'STATE_CONFLICT' });
    await releaseCommand(handle.db, first.id);
    expect(await claimCommand({ ...input, at })).toEqual({ kind: 'busy' });
    await completeCommand({ db: handle.db, id: second.id, at, result: { importBatchId: 'current' } });
    await releaseCommand(handle.db, second.id);
    expect(await claimCommand({ ...input, at })).toEqual({ kind: 'replay', result: { importBatchId: 'current' } });
  } finally {
    await handle.close();
  }
});

it('提交回执写入失败时业务与审计一起回滚，重试可提交并重放', async () => {
  const handle = await createDb({ driver: 'pglite' });
  const uploadDir = await mkdtemp(join(tmpdir(), 'sw-idempotency-bom-'));
  try {
    await migrate(handle.exec);
    const actor = aUser({ roles: ['admin'] });
    const imports = importBatchRepository(handle.db);
    const api = composeImports({ db: handle.db, uploadDir, timeZone: 'Asia/Shanghai' });
    const bytes = new TextEncoder().encode('产品条码,产品名称,成品翻单次数,累计数量,子件条码,子件名称\n0690000000149,合成成品,1,2,70000001,合成子件');
    const detected = DetectResponseSchema.parse(await api.detect({ fileName: 'atomic-bom.csv', mime: 'text/csv', bytes }, actor));
    const { importBatchId: id } = await api.start({ fileId: entityId(detected.fileId), template: 'bom-v1' }, actor);
    const submitted = await imports.get(id);
    const auditsBefore = await countAudit(handle.db, id);
    const metadata = { idempotencyKey: 'atomic-key', expectedRevision: 0 };
    await handle.exec('alter table command_idempotency add constraint test_fail_receipt check (completed_at is null)');
    await expect(api.commit(id, actor, metadata)).rejects.toThrow();
    const rolledBack = await imports.get(id);
    expect(rolledBack).toMatchObject({ status: 'parsed', committedAt: null });
    expect(rolledBack.revision ?? 0).toBe(0);
    expect(await countAudit(handle.db, id)).toBe(auditsBefore);
    expect(await handle.exec('select part_code_raw from bom_lines')).toMatchObject([{ rows: [] }]);
    await handle.exec('alter table command_idempotency drop constraint test_fail_receipt');
    await expect(api.commit(id, actor, metadata)).resolves.toEqual({ importBatchId: id });
    await expect(api.commit(id, actor, metadata)).resolves.toEqual({ importBatchId: id });
    expect(submitted.revision ?? 0).toBe(0);
    expect(await imports.get(id)).toMatchObject({ status: 'committed', revision: 1 });
    expect(await countAudit(handle.db, id)).toBe(auditsBefore + 1);
    expect(await handle.exec('select part_code_raw from bom_lines')).toMatchObject([{ rows: [{ part_code_raw: '70000001' }] }]);
  } finally {
    await handle.close();
    await rm(uploadDir, { recursive: true, force: true });
  }
});
