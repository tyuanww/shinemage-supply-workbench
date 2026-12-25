import { describe, expect, it } from 'vitest';
import type { BomLine, ImportBatch, ImportRow } from '../../packages/domain/src/index.js';
import { entityId, orderLineId, productId } from '../../packages/domain/src/index.js';
import { makeCommitImport, makeSaveImportDecisions } from '../../packages/application/src/imports/index.js';
import { StateConflictError } from '../../packages/application/src/shared/errors.js';
import { createDb } from '../../packages/persistence/src/client.js';
import { migrate } from '../../packages/persistence/src/migrate.js';
import { requireDatabase } from '../../packages/persistence/src/require-database.js';
import { placeholderStores } from '../../packages/persistence/src/repositories/index.js';
import { auditRepository } from '../../packages/persistence/src/repositories/audit-log.js';
import { importBatchRepository } from '../../packages/persistence/src/repositories/import-batches.js';
import { bomLineRepository, productRepository } from '../../packages/persistence/src/repositories/products.js';
import { createUnitOfWork } from '../../packages/persistence/src/unit-of-work.js';
import { aUser, FixedClock } from '../../packages/testkit/src/index.js';

const url = process.env.DATABASE_URL;
const pgIt = url === undefined ? it.skip : it;

describe.skipIf(url === undefined)('导入并发', () => {
  pgIt('同批确认先准备写入时，并发保存决定等待并报告修订冲突', async () => {
    if (url === undefined) throw new Error('需要 DATABASE_URL');
    const handle = await createDb({ driver: 'pg', url });
    const at = '2026-11-12T00:00:00.000Z';
    const clock = new FixedClock(at);
    const actor = aUser({ id: entityId('import-decision-race-buyer'), roles: ['buyer'], name: '采购' });
    const batch = {
      id: entityId('import-decision-race'), createdAt: at, updatedAt: at, fileId: entityId('import-decision-race-file'),
      template: 'po-master-v1', factoryPartyId: null, status: 'parsed', coverage: 'full_snapshot',
      fileMeta: {}, stats: {}, decisions: {}, revision: 1, createdBy: actor.id,
      committedBy: null, committedAt: null, rolledBackBy: null, rolledBackAt: null, error: null,
    } satisfies ImportBatch;
    const row = {
      id: entityId('import-decision-race-row'), importBatchId: batch.id, sheetName: '采购总表', rowNo: 1,
      raw: {}, parsed: {}, issues: [], action: 'create', targetId: null, skipReason: null,
    } satisfies ImportRow;
    const repo = importBatchRepository(handle.db);
    const ready = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    try {
      await migrate(handle.exec);
      await repo.save(batch);
      await repo.saveRow(row);
      const uow = createUnitOfWork(handle.db, (tx) => {
        const db = requireDatabase(tx);
        return { ...placeholderStores(), imports: importBatchRepository(db), audit: auditRepository(db) };
      });
      const decisionUow = createUnitOfWork(handle.db, (tx) => {
        const db = requireDatabase(tx);
        const imports = importBatchRepository(db);
        return { imports: {
          ...imports,
          async saveConditional(entity: ImportBatch, revision: number) {
            await db.execute("set local application_name = 'test-import-decision-race'");
            return imports.saveConditional?.(entity, revision) ?? false;
          },
        }, audit: auditRepository(db) };
      });
      const commit = makeCommitImport({ uow, clock, executors: [{ template: batch.template, async run({ tx }) {
        await tx.imports.saveRow({ ...row, targetId: orderLineId('applied-line') });
        ready.resolve();
        await finish.promise;
        return { affectedLineIds: [], presentLineIds: [] };
      } }] });
      const committing = commit({ importBatchId: batch.id, expectedRevision: 1 }, actor).catch((error: unknown) => {
        ready.reject(error);
        throw error;
      });
      const deciding = ready.promise.then(() => makeSaveImportDecisions({ uow: decisionUow, clock })({
        importBatchId: batch.id, expectedRevision: 1,
        decisions: { issueDecisions: {}, conflictResolutions: [], rowSkips: [{ rowId: row.id, reason: '稍后核对' }] },
      }, actor));
      const settled = Promise.allSettled([committing, deciding]);
      try {
        await expect.poll(() => handle.exec(`
          select exists (
            select 1 from pg_stat_activity where datname = current_database()
              and application_name = 'test-import-decision-race' and wait_event_type = 'Lock'
          ) as waiting
        `), { timeout: 5000 }).toMatchObject({ rows: [{ waiting: true }] });
      } finally {
        finish.resolve();
        await settled;
      }

      const [committed, decided] = await settled;
      expect(committed).toEqual({ status: 'fulfilled', value: { importBatchId: batch.id } });
      expect(decided).toEqual({ status: 'rejected', reason: expect.any(StateConflictError) });
      expect(decided).toMatchObject({ reason: { details: { state: 'revision' } } });
      expect(await repo.get(batch.id)).toMatchObject({ status: 'committed', revision: 2, decisions: {} });
      expect(await repo.listRows(batch.id)).toEqual([{ ...row, targetId: 'applied-line' }]);
    } finally {
      await handle.exec("delete from audit_log where entity_id = 'import-decision-race'");
      await handle.exec("delete from import_rows where import_batch_id = 'import-decision-race'");
      await handle.exec("delete from import_batches where id = 'import-decision-race'");
      await handle.close();
    }
  });

  pgIt('两个并发 BOM 提交同一 barcode，不重复也不丢行', async () => {
    if (url === undefined) throw new Error('需要 DATABASE_URL');
    const handle = await createDb({ driver: 'pg', url });
    try {
      await migrate(handle.exec);
      await clean(handle.exec);
      const uow = createUnitOfWork(handle.db, (tx) => {
        const db = requireDatabase(tx);
        return { ...placeholderStores(), bomLines: bomLineRepository(db), products: productRepository(db) };
      });
      const barrier = makeBarrier();
      const submit = (parts: readonly string[]) => uow.run(async (tx) => {
        barrier.arrive();
        await barrier.wait();
        await tx.bomLines.replace('X10-BOM', parts.map((part) => line(part)));
      });
      await Promise.all([submit(['A1', 'A2', 'A3']), submit(['B1', 'B2', 'B3'])]);
      const parts = await partCodes(handle.exec);
      expect(parts).toHaveLength(3);
      expect([['A1', 'A2', 'A3'], ['B1', 'B2', 'B3']]).toContainEqual(parts);
    } finally {
      await clean(handle.exec);
      await handle.close();
    }
  });

  pgIt('两个并发商品档案提交同一 barcode，一个成功一个明确状态冲突', async () => {
    if (url === undefined) throw new Error('需要 DATABASE_URL');
    const handle = await createDb({ driver: 'pg', url });
    try {
      await migrate(handle.exec);
      await clean(handle.exec);
      const uow = createUnitOfWork(handle.db, (tx) => {
        const db = requireDatabase(tx);
        return { ...placeholderStores(), bomLines: bomLineRepository(db), products: productRepository(db) };
      });
      const barrier = makeBarrier();
      const submit = (id: string) => uow.run(async (tx) => {
        barrier.arrive();
        await barrier.wait();
        await tx.products.save(product(id));
      });
      const settled = await Promise.allSettled([submit('x10-product-a'), submit('x10-product-b')]);
      expect(settled.filter((item) => item.status === 'fulfilled')).toHaveLength(1);
      const rejected = settled.filter((item) => item.status === 'rejected');
      expect(rejected).toHaveLength(1);
      expect(rejected[0]?.status === 'rejected' ? rejected[0].reason : undefined).toBeInstanceOf(StateConflictError);
      const count = await handle.exec("select count(*)::int as total from products where barcode_raw = 'X10-PRODUCT'");
      expect(rowsOf(count)[0]?.total).toBe(1);
    } finally {
      await clean(handle.exec);
      await handle.close();
    }
  });
});

function line(part: string): BomLine {
  return {
    productBarcodeRaw: 'X10-BOM',
    productName: '并发产品',
    reorderCount: null,
    cumulativeQty: null,
    partCodeRaw: part,
    partName: part,
    importBatchId: entityId('x10-batch'),
    rowNo: 1,
    mergedFill: false,
  };
}

function product(id: string) {
  return {
    id: productId(id),
    createdAt: '2026-11-12T00:00:00.000Z',
    updatedAt: '2026-11-12T00:00:00.000Z',
    barcodeRaw: 'X10-PRODUCT',
    barcodeBase: 'X10-PRODUCT',
    filingName: null,
    spuKey: null,
    filingNo: null,
    skuName: '并发产品',
    netContent: null,
    casePack: null,
    outerSize: null,
    productLine: null,
    fieldSources: {},
    importBatchId: null,
    rowNo: null,
    editedBy: null,
    editedAt: null,
  };
}

async function clean(exec: (statement: string) => Promise<unknown>): Promise<void> {
  await exec("delete from bom_lines where product_barcode_raw = 'X10-BOM'");
  await exec("delete from products where barcode_raw = 'X10-PRODUCT'");
}

async function partCodes(exec: (statement: string) => Promise<unknown>): Promise<string[]> {
  const result = await exec("select part_code_raw from bom_lines where product_barcode_raw = 'X10-BOM' order by part_code_raw");
  return rowsOf(result).flatMap((row) => (typeof row.part_code_raw === 'string' ? [row.part_code_raw] : [])).sort();
}

function makeBarrier(): { arrive(): void; wait(): Promise<void> } {
  let arrived = 0;
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => { release = resolve; });
  return {
    arrive() {
      arrived += 1;
      if (arrived === 2) release();
    },
    wait: () => gate,
  };
}

function rowsOf(result: unknown): Array<Record<string, unknown>> {
  const candidate = Array.isArray(result) ? result[0] : result;
  if (typeof candidate !== 'object' || candidate === null || !('rows' in candidate) || !Array.isArray(candidate.rows)) return [];
  const list: unknown[] = candidate.rows;
  return list.filter((row): row is Record<string, unknown> => typeof row === 'object' && row !== null);
}
