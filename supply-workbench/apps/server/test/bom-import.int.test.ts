import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { devAuth } from '@sw/auth';
import { ImportBatchSummarySchema, ImportRowViewSchema, listResponseSchema } from '@sw/contracts';
import { createDb, migrate, seed, userDirectory } from '@sw/persistence';
import { expect, it } from 'vitest';
import { BOM_COLUMNS } from '../../../packages/importers/src/templates/bom-v1/columns.js';
import { composeImports } from '../src/composition/imports.js';
import { composeProductArchive, productAttachmentMaxBytes } from '../src/composition/product-archive.js';
import { buildHttpApp } from '../src/http/app.js';
import { registerImportRoutes } from '../src/http/imports/routes.js';
import { registerProductRoutes } from '../src/http/product-archive/routes.js';
import { loginAs } from './helpers/server.js';

const requireImporter = createRequire(new URL('../../../packages/importers/package.json', import.meta.url));
const XLSX = requireImporter('xlsx');

const product = '0690000000001';
const unrelated = '0690000000002';
const partA = '9900000001';
const partB = '9900000002';
const partC = '9900000003';
const partD = '9900000004';
const partE = '9900000005';
const owner = '合成子件负责人';
const productRoute = '/api/v1/products/ir09-product';
const importsRoute = '/api/v1/imports';

type BomInputRow = readonly (string | number)[];

it('BOM 正常上传保留 A、新增 B，支持同键更新并保护未变组和失败提交的来源', async () => {
  const opened = await open();
  try {
    const retained = row(product, { part: partA });
    const added = row(product, { part: partB });
    const other = row(unrelated, { part: partC });
    const original = await opened.upload('initial.xlsx', [retained, other]);
    expect((await opened.commit(original)).statusCode).toBe(200);
    await opened.setOwner();
    const originalOther = { barcode: unrelated, part: partC, batch: original.id, row: 3 };

    const updateRows = [retained, added, BOM_COLUMNS, other];
    const update = await opened.upload('add-b.xlsx', updateRows);
    expect(await opened.actions(update.id)).toEqual(['unchanged', 'create', 'skip', 'unchanged']);
    expect(previewParts(update)).toEqual([
      { barcode: product, parts: [{ partCode: partA, kind: 'retained' }, { partCode: partB, kind: 'added' }] },
      { barcode: unrelated, parts: [{ partCode: partC, kind: 'retained' }] },
    ]);
    expect(await opened.materials()).toMatchObject({ parts: [{ partCodeRaw: partA, ownerName: owner }] });
    expect(await opened.sources()).toEqual([{ barcode: product, part: partA, batch: original.id, row: 2 }, originalOther]);

    expect((await opened.commit(update)).statusCode).toBe(200);
    const firstUpdateSources = [
      { barcode: product, part: partA, batch: update.id, row: 2 }, { barcode: product, part: partB, batch: update.id, row: 3 }, originalOther,
    ];
    const updatedParts = [{ partCodeRaw: partA, ownerName: owner }, { partCodeRaw: partB, ownerName: null }];
    expect(await opened.materials()).toMatchObject({ parts: updatedParts });
    expect(await opened.sources()).toEqual(firstUpdateSources);

    const replay = await opened.upload('add-b-renamed.xlsx', updateRows);
    expect(replay.file.sha256).toBe(update.file.sha256);
    expect(await opened.actions(replay.id)).toEqual(['unchanged', 'unchanged', 'skip', 'unchanged']);
    expect(replay.bomPreview?.groups.flatMap(({ parts }) => parts.map(({ kind }) => kind))).toEqual(['retained', 'retained', 'retained']);
    expect((await opened.commit(replay)).statusCode).toBe(200);
    expect(await opened.sources()).toEqual(firstUpdateSources);

    await opened.setOwner({ partCodeRaw: partB, ownerName: '合成乙子件负责人' });
    expect(await opened.materials()).toMatchObject({ parts: [{ partCodeRaw: partA, ownerName: owner }, { partCodeRaw: partB, ownerName: '合成乙子件负责人' }] });
    const removal = await opened.upload('complete-list-a.xlsx', [retained]);
    expect(await opened.actions(removal.id)).toEqual(['update']);
    expect(previewParts(removal)).toEqual([
      { barcode: product, parts: [{ partCode: partB, kind: 'removed' }, { partCode: partA, kind: 'retained' }] },
    ]);
    expect(removal.bomPreview?.groups[0]?.parts[0]).toMatchObject({
      partCode: partB, rowNo: null, before: { partName: '合成子件' }, after: null,
    });
    expect(await opened.managerStatus(removal.id)).toEqual({ get: 403, commit: 403 });
    expect((await opened.trySkip(removal.id)).statusCode).toBe(400);
    await opened.setOwner({ partCodeRaw: partB, ownerName: '预览后新分派的负责人' });
    const staleOwnerResponse = await opened.commit(removal);
    expect(staleOwnerResponse.statusCode).toBe(409);
    expect(staleOwnerResponse.json()).toMatchObject({ error: { details: { state: 'BOM_PREVIEW_CHANGED' } } });
    expect(await opened.batch(removal.id)).toMatchObject({ bomPreview: { stale: true } });
    expect(await opened.materials()).toMatchObject({ parts: [{ partCodeRaw: partA, ownerName: owner }, {
      partCodeRaw: partB, ownerName: '预览后新分派的负责人',
    }] });
    expect(await opened.sources()).toEqual(firstUpdateSources);
    const confirmedRemoval = await opened.upload('complete-list-a-refreshed.xlsx', [retained]);
    expect((await opened.commit(confirmedRemoval)).statusCode).toBe(200);
    expect(await opened.materials()).toMatchObject({ parts: [{ partCodeRaw: partA, ownerName: owner }] });
    expect(await opened.sources()).toEqual([{ barcode: product, part: partA, batch: confirmedRemoval.id, row: 2 }, originalOther]);

    const restored = await opened.upload('add-b-again.xlsx', updateRows);
    expect((await opened.commit(restored)).statusCode).toBe(200);
    const updatedSources = [
      { barcode: product, part: partA, batch: restored.id, row: 2 }, { barcode: product, part: partB, batch: restored.id, row: 3 }, originalOther,
    ];
    expect(await opened.materials()).toMatchObject({ parts: updatedParts });
    expect(await opened.sources()).toEqual(updatedSources);

    const failed = await opened.upload('bad-count.xlsx', [retained, added, row(product, { part: partD }), other, row(unrelated, { part: partD, reorderCount: 2_147_483_648 })]);
    expect((await opened.commit(failed)).statusCode).toBe(500);
    expect(await opened.batch(failed.id)).toMatchObject({ status: 'parsed', committedAt: null });
    expect(await opened.materials()).toMatchObject({ parts: updatedParts });
    expect(await opened.sources()).toEqual(updatedSources);

    const corrected = await opened.upload('corrected-count.xlsx', [retained, added, row(product, { part: partD }), other, row(unrelated, { part: partD })]);
    expect((await opened.commit(corrected)).statusCode).toBe(200);
    expect(await opened.sources()).toEqual([
      { barcode: product, part: partA, batch: corrected.id, row: 2 }, { barcode: product, part: partB, batch: corrected.id, row: 3 }, { barcode: product, part: partD, batch: corrected.id, row: 4 },
      { barcode: unrelated, part: partC, batch: corrected.id, row: 5 }, { barcode: unrelated, part: partD, batch: corrected.id, row: 6 },
    ]);

    const revisedA = row(product, { part: partA, reorderCount: 3, cumulativeQty: 123.4567, partName: '合成修订子件' });
    const revised = await opened.upload('revised-same-parts.xlsx', [revisedA, added, row(product, { part: partD })]);
    expect(await opened.actions(revised.id)).toEqual(['update', 'unchanged', 'unchanged']);
    expect(revised.bomPreview?.groups[0]).toMatchObject({
      barcode: product,
      quantities: { before: { cumulativeQty: 100 }, after: { cumulativeQty: 123.4567 } },
      parts: [
        { kind: 'changed', partCode: partA, rowNo: 2, before: { partName: '合成子件' }, after: { partName: '合成修订子件' } },
        { kind: 'retained', partCode: partB },
        { kind: 'retained', partCode: partD },
      ],
    });
    expect((await opened.commit(revised)).statusCode).toBe(200);
    expect(await opened.overview()).toMatchObject({ bomHeader: { reorderCount: 3, cumulativeQty: 123.4567 } });
    expect(await opened.materials()).toMatchObject({ parts: [
      { partCodeRaw: partA, partName: '合成修订子件', ownerName: owner }, { partCodeRaw: partB }, { partCodeRaw: partD },
    ] });
    expect(await opened.sources()).toEqual([
      { barcode: product, part: partA, batch: revised.id, row: 2 }, { barcode: product, part: partB, batch: revised.id, row: 3 }, { barcode: product, part: partD, batch: revised.id, row: 4 },
      { barcode: unrelated, part: partC, batch: corrected.id, row: 5 }, { barcode: unrelated, part: partD, batch: corrected.id, row: 6 },
    ]);

    const reordered = await opened.upload('reordered-parts.xlsx', [added, revisedA, row(product, { part: partD })]);
    expect(await opened.actions(reordered.id)).toEqual(['update', 'unchanged', 'unchanged']);
    expect((await opened.commit(reordered)).statusCode).toBe(200);
    expect(await opened.overview()).toMatchObject({ bomHeader: { reorderCount: 1, cumulativeQty: 100 } });

    const existingRows = [added, revisedA, row(product, { part: partD })];
    const duplicated = await opened.upload('duplicate-part.xlsx', [...existingRows, row(product, { part: partD })]);
    expect(await opened.actions(duplicated.id)).toEqual(['unchanged', 'unchanged', 'unchanged', 'create']);
    expect((await opened.commit(duplicated)).statusCode).toBe(200);
    const deduplicated = await opened.upload('complete-list-deduplicated.xlsx', existingRows);
    expect(await opened.actions(deduplicated.id)).toEqual(['update', 'unchanged', 'unchanged']);
    expect((await opened.commit(deduplicated)).statusCode).toBe(200);
    expect(await opened.materials()).toMatchObject({ parts: [{ partCodeRaw: partB }, { partCodeRaw: partA }, { partCodeRaw: partD }] });

    const stale = await opened.upload('stale-removal.xlsx', [revisedA, row(product, { part: partD })]);
    const competing = await opened.upload('add-e.xlsx', [...existingRows, row(product, { part: partE })]);
    expect((await opened.commit(competing)).statusCode).toBe(200);
    const current = await opened.sources();
    expect(await opened.batch(stale.id)).toMatchObject({ revision: 0, bomPreview: { stale: true } });
    expect((await opened.batch(competing.id)).bomPreview?.stale).toBe(false);
    const rejected = await opened.commit(stale);
    expect(rejected.statusCode).toBe(409);
    expect(rejected.json()).toMatchObject({ error: { details: { state: 'BOM_PREVIEW_CHANGED' } } });
    expect(await opened.sources()).toEqual(current);

    const incomplete = await opened.upload('missing-part.xlsx', [revisedA, row(product, { part: '' })]);
    expect(incomplete).toMatchObject({ status: 'failed', error: expect.stringContaining('第 3 行缺少') });
    expect((await opened.commit(incomplete)).statusCode).toBe(409);
    expect(await opened.sources()).toEqual(current);

    await opened.simulateLegacy(competing.id);
    expect(await opened.batch(competing.id)).toMatchObject({ status: 'committed' });
    expect((await opened.batch(competing.id)).bomPreview).toBeUndefined();
    await opened.simulateLegacy(stale.id);
    expect(await opened.batch(stale.id)).toMatchObject({ status: 'parsed' });
    expect((await opened.batch(stale.id)).bomPreview).toBeUndefined();
    const rejectedLegacy = await opened.commit(stale);
    expect(rejectedLegacy.statusCode).toBe(409);
    expect(rejectedLegacy.json()).toMatchObject({ error: { details: { state: 'BOM_PREVIEW_REQUIRED' } } });
    expect(await opened.sources()).toEqual(current);
  } finally {
    await opened.close();
  }
});

function previewParts(batch: ReturnType<typeof ImportBatchSummarySchema.parse>) {
  return batch.bomPreview?.groups.map(({ barcode, parts }) => ({ barcode, parts: parts.map(({ partCode, kind }) => ({ partCode, kind })) }));
}

function row(barcode: string, { part, reorderCount = 1, cumulativeQty = 100, partName = '合成子件' }: {
  readonly part: string;
  readonly reorderCount?: number;
  readonly cumulativeQty?: number;
  readonly partName?: string;
}): BomInputRow {
  return [barcode, '合成成品', reorderCount, cumulativeQty, part, partName];
}

async function open() {
  const pgUrl = process.env.IR09_TEST_DATABASE_URL;
  if (pgUrl !== undefined) {
    const parsed = new URL(pgUrl);
    if (parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/ir09_bom_proof') throw new Error('只允许使用 IR-09 一次性 PostgreSQL 测试库');
  }
  const handle = await createDb(pgUrl === undefined ? { driver: 'pglite' } : { driver: 'pg', url: pgUrl });
  const uploadDir = await mkdtemp(path.join(tmpdir(), 'sw-ir09-'));
  await migrate(handle.exec);
  await seed(handle.exec);
  await handle.exec(`
    INSERT INTO products (id, sku_name, barcode_raw, barcode_base, field_sources, created_at, updated_at)
    VALUES ('ir09-product', '合成成品甲', '${product}', '${product}', '{}', now(), now())
    ON CONFLICT DO NOTHING
  `);
  const config = { db: handle.db, uploadDir, timeZone: 'Asia/Shanghai' };
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'dev-code', secret: '0123456789abcdef0123456789abcdef' }),
    register: (server) => {
      registerImportRoutes(server, composeImports(config));
      registerProductRoutes({ app: server, api: composeProductArchive(config), attachmentMaxBytes: productAttachmentMaxBytes() });
    },
  });
  const buyer = await loginAs(app, 'buyer');
  const reviewer = await loginAs(app, 'reviewer');
  const manager = await loginAs(app, 'manager');
  const headers = { cookie: buyer };
  return {
    async upload(name: string, rows: readonly BomInputRow[]) {
      const detected = await app.inject({ method: 'POST', url: `${importsRoute}/detect`, ...uploadOf({ cookie: buyer, name, rows }) });
      expect(detected.statusCode, detected.body).toBe(200);
      const started = await app.inject({
        method: 'POST', url: importsRoute, headers, payload: { template: 'bom-v1', fileId: detected.json<{ fileId: string }>().fileId },
      });
      expect(started.statusCode, started.body).toBe(200);
      return ImportBatchSummarySchema.parse(started.json());
    },
    async actions(id: string) {
      const response = await app.inject({ url: `${importsRoute}/${id}/rows`, headers });
      expect(response.statusCode, response.body).toBe(200);
      return listResponseSchema(ImportRowViewSchema).parse(response.json()).items.map(({ action }) => action);
    },
    async managerStatus(id: string) {
      const headers = { cookie: manager };
      const [get, commit] = await Promise.all([
        app.inject({ url: `${importsRoute}/${id}`, headers }),
        app.inject({ method: 'POST', url: `${importsRoute}/${id}/commit`, headers, payload: { expectedRevision: 0 } }),
      ]);
      return { get: get.statusCode, commit: commit.statusCode };
    },
    async trySkip(id: string) {
      const response = await app.inject({ url: `${importsRoute}/${id}/rows`, headers });
      const first = listResponseSchema(ImportRowViewSchema).parse(response.json()).items[0];
      if (first === undefined) throw new Error('缺少待跳过的合成 BOM 行');
      return app.inject({ method: 'PUT', url: `${importsRoute}/${id}/decisions`, headers, payload: {
        issueDecisions: {}, rowSkips: [{ rowId: first.id, reason: '合成跳行' }], conflictResolutions: [], expectedRevision: 0,
      } });
    },
    async simulateLegacy(id: string) {
      if (!/^[0-9a-f-]+$/iu.test(id)) throw new Error('测试批次 ID 不合法');
      await handle.exec(`UPDATE import_batches SET file_meta = file_meta - 'bomPreview' - 'bomBaseline' WHERE id = '${id}'`);
    },
    async batch(id: string) {
      const response = await app.inject({ url: `${importsRoute}/${id}`, headers });
      expect(response.statusCode, response.body).toBe(200);
      return ImportBatchSummarySchema.parse(response.json());
    },
    async commit(batch: { readonly id: string; readonly revision?: number | undefined }) {
      return app.inject({ method: 'POST', url: `${importsRoute}/${batch.id}/commit`, headers, payload: { expectedRevision: batch.revision ?? 0 } });
    },
    async setOwner(payload = { partCodeRaw: partA, ownerName: owner }) {
      const response = await app.inject({
        method: 'PUT', url: `${productRoute}/owner`, headers: { cookie: reviewer }, payload,
      });
      expect(response.statusCode, response.body).toBe(200);
    },
    async overview() {
      const response = await app.inject({ url: productRoute, headers });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    },
    async materials() {
      const response = await app.inject({ url: `${productRoute}/materials?owners=1`, headers });
      expect(response.statusCode, response.body).toBe(200);
      return response.json();
    },
    async sources() {
      const result = await handle.exec(`
        SELECT product_barcode_raw as barcode, part_code_raw as part, import_batch_id as batch, row_no as row
        FROM bom_lines WHERE product_barcode_raw IN ('${product}', '${unrelated}') ORDER BY product_barcode_raw, row_no
      `);
      const query = Array.isArray(result) ? result[0] : result;
      if (typeof query !== 'object' || query === null || !('rows' in query)) throw new Error('BOM 来源查询没有结果');
      return query.rows;
    },
    async close() {
      await app.close();
      await handle.close();
      await rm(uploadDir, { recursive: true });
    },
  };
}

function uploadOf({ cookie, name, rows }: { readonly cookie: string; readonly name: string; readonly rows: readonly BomInputRow[] }) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([BOM_COLUMNS, ...rows]), 'BOM');
  const bytes: Buffer = XLSX.write(book, { type: 'buffer', bookType: 'xlsx' });
  const boundary = '----sw-ir09-bom';
  return {
    headers: { cookie, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}
