import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';
import { entityId, type PartyAlias } from '../../packages/domain/src/index.js';
import { aliasRepository, createDb, migrate, requireDatabase } from '../../packages/persistence/src/index.js';

const firstAt = '2026-10-12T00:00:00.000Z';
const nextAt = '2026-10-13T00:00:00.000Z';
let handle: Awaited<ReturnType<typeof createDb>>;

beforeAll(async () => {
  handle = await createDb({ driver: 'pglite' });
  await migrate(handle.exec);
});

afterAll(async () => {
  await handle.close();
});

it.each([{ count: 300, queries: 1 }, { count: 501, queries: 2 }])(
  '$count 个供应商仅执行 $queries 次别名查询及 $queries 次写入',
  async ({ count, queries }) => {
    const repo = aliasRepository(handle.db);
    const aliases = Array.from({ length: count }, (_, index) => anAlias(`bulk-${count}-${index}`));
    const names = aliases.map(({ normName }) => normName);

    const writes = await captureStatements(() => repo.saveObservations(aliases));
    const reads = await captureStatements(async () => {
      const stored = await repo.listByNormNames([...names, ...names, `missing-${count}`]);
      expect(stored).toHaveLength(count);
      expect(new Map(stored.map((alias) => [alias.normName, alias]))).toEqual(new Map(aliases.map((alias) => [alias.normName, alias])));
    });

    expect(writes).toHaveLength(queries);
    expect(reads).toHaveLength(queries);
  },
);

it('空数组不执行别名读写 SQL', async () => {
  const repo = aliasRepository(handle.db);
  expect(await captureStatements(async () => {
    expect(await repo.listByNormNames([])).toEqual([]);
    await repo.saveObservations([]);
  })).toEqual([]);
});

it.each([
  { name: 'pending-new', status: 'pending', firstBatch: null },
  { name: 'pending-old', status: 'pending', firstBatch: entityId('old-batch') },
  { name: 'already-approved', status: 'approved', firstBatch: entityId('approved-batch') },
  { name: 'already-rejected', status: 'rejected', firstBatch: null },
] as const)('按规范名更新 $name 的累计值并保留历史身份和审核决定', async ({ name, status, firstBatch }) => {
  const repo = aliasRepository(handle.db);
  const historical = anAlias(name, {
    id: entityId(`legacy-key-${name}`),
    status,
    firstSeenImportBatchId: firstBatch,
    seenCount: 31,
    seenBatchCount: 6,
    partyId: status === 'approved' ? entityId('reviewed-party') : null,
    reviewedBy: status === 'pending' ? null : entityId('reviewer'),
    reviewedAt: status === 'pending' ? null : firstAt,
  });
  const observed = anAlias(name, { createdAt: nextAt, updatedAt: nextAt, rawName: `新写法 ${name}`, seenCount: 35, seenBatchCount: 7 });
  await repo.save(historical);

  await repo.saveObservations([observed]);

  const expected = {
    ...historical,
    rawName: status === 'pending' ? observed.rawName : historical.rawName,
    firstSeenImportBatchId: status === 'pending' && firstBatch === null ? observed.firstSeenImportBatchId : firstBatch,
    seenCount: 35,
    seenBatchCount: 7,
    updatedAt: nextAt,
  };
  expect(await repo.listByNormNames([name])).toEqual([expected]);
  expect(await repo.get(historical.id)).toEqual(expected);
  expect(await repo.find(observed.id)).toBeUndefined();
});

it('旧记录的未知审核状态沿用待审口径，补齐首次来源并可在审核队列中查到', async () => {
  const repo = aliasRepository(handle.db);
  const previous = anAlias('legacy-status', { rawName: '旧写法', firstSeenImportBatchId: null });
  await repo.save(previous);
  await handle.exec("update party_aliases set status = 'legacy' where norm_name = 'legacy-status'");

  const observed = { ...previous, rawName: '新写法', firstSeenImportBatchId: entityId('first-batch'), seenCount: 4 };
  await repo.saveObservations([observed]);

  expect(await repo.get(previous.id)).toEqual(observed);
  const result = await handle.exec("select status from party_aliases where norm_name = 'legacy-status'");
  expect(Array.isArray(result) ? result[0] : result).toMatchObject({ rows: [{ status: 'pending' }] });
});

it('单条保存时缺省的导入批次数仍按零写入', async () => {
  const repo = aliasRepository(handle.db);
  const withCount = anAlias('legacy-missing-count');
  const { seenBatchCount, ...legacy } = withCount;
  await repo.save(withCount);
  expect(await repo.get(legacy.id)).toHaveProperty('seenBatchCount', seenBatchCount);
  await repo.save(legacy);
  expect(await repo.get(legacy.id)).toEqual({ ...legacy, seenBatchCount: 0 });
});

it.each(['historical', 'same-import'] as const)('第 501 条记录与 %s 的 ID 冲突时回滚整批', async (collision) => {
  const repo = aliasRepository(handle.db);
  const historical = anAlias(`untouched-${collision}`);
  await repo.save(historical);
  const head = anAlias(`rollback-${collision}-0`);
  const firstChunk = [head, ...Array.from({ length: 499 }, (_, index) => anAlias(`rollback-${collision}-${index + 1}`))];
  const conflicting = anAlias(`conflicting-${collision}`, { id: collision === 'historical' ? historical.id : head.id });
  const observations = [...firstChunk, conflicting];

  const result = handle.db.transaction((tx) => aliasRepository(requireDatabase(tx)).saveObservations(observations));

  await expect(result).rejects.toBeInstanceOf(StateConflictError);
  expect(await repo.listByNormNames(observations.map(({ normName }) => normName))).toEqual([]);
  expect(await repo.get(historical.id)).toEqual(historical);
});

function anAlias(name: string, overrides: Partial<PartyAlias> = {}): PartyAlias {
  return {
    id: entityId(`alias:${name}`),
    createdAt: firstAt,
    updatedAt: firstAt,
    rawName: name,
    normName: name,
    partyId: null,
    status: 'pending',
    firstSeenImportBatchId: entityId('import-batch'),
    seenCount: 3,
    seenBatchCount: 1,
    reviewedBy: null,
    reviewedAt: null,
    ...overrides,
  };
}

async function captureStatements(run: () => Promise<void>): Promise<string[]> {
  const client = handle.db.$client;
  if (!('transaction' in client)) throw new Error('需要 PGlite 测试库');
  const query = vi.spyOn(client, 'query');
  try {
    await run();
    return query.mock.calls.map(([statement]) => statement);
  } finally {
    query.mockRestore();
  }
}
