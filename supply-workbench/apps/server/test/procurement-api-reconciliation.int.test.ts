import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ImportBatchSummarySchema, ImportRowViewSchema, listResponseSchema, OrderLineRowSchema } from '@sw/contracts';
import { importBatchRepository } from '@sw/persistence';
import { expect, it, vi } from 'vitest';
import { z } from 'zod';
import { PO_MASTER_SHEET_NAME, REQUIRED_COLUMNS } from '../../../packages/importers/src/templates/po-master-v1/columns.js';
import { write } from '../../../packages/report-renderers/src/xlsx/writer.js';
import { must, openProcurementImport, procurementImportClient } from './helpers/procurement-import.js';
import { compareProofRows, pullProofPages, readProofJournal, type ProofPeriod, type ProofRow, type ProofSourceRow } from './helpers/procurement-api-proof.js';
import { verifyOfflineProcurementCommand, type OfflineReceipt } from './helpers/procurement-api-offline.js';

const window: ProofPeriod = { scope: 'synthetic-procurement-finished', from: '2026-11-23', through: '2026-11-29' };
const syntheticUnitContract = { period: window, unit: '个' };
const demoSnapshotId = 'synthetic-capture-1129';
const rows = [
  { externalId: 'line-a', version: '7', po: 'PO20261129002001', barcode: '0000000000101', name: '合成采购品甲', quantity: 70, unit: '个', status: '进行中' },
  { externalId: 'line-b', version: '2', po: 'PO20261129002002', barcode: '0000000000102', name: '合成采购品乙', quantity: 20, unit: '个', status: '未开始' },
  { externalId: 'line-c', version: '5', po: 'PO20261129002003', barcode: '0000000000103', name: '合成采购品丙', quantity: 10, unit: '个', status: '已完成' },
] as const satisfies readonly ProofSourceRow[];
const [firstRow, secondRow, thirdRow] = rows;
const parsedFields = z.object({
  po: z.object({ value: z.object({ poNorm: z.string() }) }),
  barcodeRaw: z.object({ value: z.string() }),
  nameRaw: z.object({ value: z.string() }),
  qtyOrdered: z.object({ value: z.number() }),
  statusReported: z.object({ value: z.string() }),
  oaSubmittedOn: z.object({ value: z.iso.date() }),
});

type Answer = {
  readonly cursor: string | null;
  readonly reply: { readonly kind: 'limited' | 'timeout' } | { readonly kind: 'page'; readonly body: unknown };
};

it('同范围同期采购对账在限流和超时后接续，重复页数据只计一次', async () => {
  await withPublishedWorkbook(async ({ reference, journal, offline }) => {
    const endpoint = await serve([
      supply({ rows: [firstRow, secondRow], nextCursor: 'next' }),
      { cursor: 'next', reply: { kind: 'limited' } },
      { cursor: 'next', reply: { kind: 'timeout' } },
      supply({ cursor: 'next', rows: [firstRow, secondRow], nextCursor: 'last' }),
      supply({ cursor: 'last', rows: [thirdRow], nextCursor: null }),
    ]);
    const request = { endpoint: endpoint.url, journal, expected: window };
    try {
      await expect(pullProofPages(request)).rejects.toThrow('UPSTREAM_429');
      const checkpoint = await readProofJournal(journal);
      expect(checkpoint.map(({ cursor }) => cursor)).toEqual([null]);
      expect(() => compareProofRows(reference, { staged: checkpoint, expected: window })).toThrow('INCOMPLETE_API_SNAPSHOT');
      await expect(pullProofPages({ ...request, timeoutMs: 500 })).rejects.toMatchObject({ name: 'TimeoutError' });
      expect(await readProofJournal(journal)).toEqual(checkpoint);

      const staged = await pullProofPages(request);
      expect(staged).toHaveLength(3);
      expect(staged[0]).toEqual(checkpoint[0]);
      expect(await pullProofPages(request)).toEqual(staged);
      expect(endpoint.requested).toEqual([null, 'next', 'next', 'next', 'last']);
      const comparison = { staged, expected: window };
      expect(compareProofRows(withSyntheticUnit(reference), comparison)).toEqual({
        aligned: true, snapshot: demoSnapshotId, distinctApiRows: 3, replayedApiRows: 2, differences: [],
        excelTotalsByUnit: { 个: 100 }, apiTotalsByUnit: { 个: 100 },
      });
      const unverified = compareProofRows(reference, comparison);
      expect(unverified.aligned).toBe(false);
      expect(unverified.differences.filter(({ kind }) => kind === 'unverified_unit')).toHaveLength(3);
      expect(() => compareProofRows(reference, { ...comparison, staged: staged.slice(-1) })).toThrow('STAGE_CORRUPT');
      const initial = must(staged[0]);
      const corrupted = [{ ...initial, raw: initial.raw + '\n' }, ...staged.slice(1)];
      expect(() => compareProofRows(reference, { ...comparison, staged: corrupted })).toThrow('STAGE_CORRUPT');
      await verifyOfflineProcurementCommand({ offline, journal, period: window });
    } finally {
      await endpoint.close();
    }
  });
});

it('采购拉取进程中断后从已保留的游标恢复，另一个来源不能复用原始页', async () => {
  await withPublishedWorkbook(async ({ reference, journal }) => {
    const endpoint = await serve([
      supply({ rows: [firstRow, secondRow], nextCursor: 'next' }),
      { cursor: 'next', reply: { kind: 'timeout' } },
      supply({ cursor: 'next', rows: [secondRow, thirdRow], nextCursor: null }),
    ]);
    const request = { endpoint: endpoint.url, journal, expected: window };
    const otherEndpoint = { ...request, endpoint: new URL('/other-orders', endpoint.url) };
    try {
      const interrupted = startPullWorker(request);
      let saved: Awaited<ReturnType<typeof readProofJournal>>;
      try {
        await vi.waitFor(() => expect(endpoint.requested).toEqual([null, 'next']), { timeout: 5_000 });
        saved = await readProofJournal(journal);
        expect(saved.map(({ cursor }) => cursor)).toEqual([null]);
      } finally {
        interrupted.worker.kill('SIGKILL');
        expect(await interrupted.exited).toEqual([null, 'SIGKILL']);
      }
      await expect(pullProofPages(otherEndpoint)).rejects.toThrow('STAGE_SOURCE_MISMATCH');
      expect(endpoint.requested).toEqual([null, 'next']);
      expect(await startPullWorker(request).exited).toEqual([0, null]);
      const recovered = await readProofJournal(journal);
      expect(recovered).toHaveLength(2);
      expect(recovered[0]).toEqual(saved[0]);
      expect(compareProofRows(withSyntheticUnit(reference), { staged: recovered, expected: window })).toMatchObject({
        aligned: true, distinctApiRows: 3, replayedApiRows: 1, apiTotalsByUnit: { 个: 100 },
      });
      await expect(pullProofPages(otherEndpoint)).rejects.toThrow('STAGE_SOURCE_MISMATCH');
      expect(await pullProofPages(request)).toEqual(recovered);
      expect(endpoint.requested).toEqual([null, 'next', 'next']);
    } finally {
      await endpoint.close();
    }
  });
});

function startPullWorker({ endpoint, journal, expected }: Parameters<typeof pullProofPages>[0]) {
  const entry = fileURLToPath(new URL('./helpers/procurement-api-proof-worker.ts', import.meta.url));
  const register = fileURLToPath(new URL('../../../tools/reconcile/register.mts', import.meta.url));
  const worker = spawn(process.execPath, ['--import', register, entry, endpoint.href, journal, JSON.stringify(expected)], { stdio: 'inherit' });
  return { worker, exited: once(worker, 'close') };
}

it('同范围同期即使总量对上，漏行、额外行、改量、单位和撤销状态仍进入差异', async () => {
  await withPublishedWorkbook(async ({ reference, journal }) => {
    const endpoint = await serve([supply({ rows: [
      { ...firstRow, quantity: 65, status: '已取消' },
      { ...secondRow, unit: '箱' },
      { ...thirdRow, externalId: 'line-d', po: 'PO20261129002004', barcode: '0000000000104', quantity: 15 },
    ], nextCursor: null })]);
    try {
      const staged = await pullProofPages({ endpoint: endpoint.url, journal, expected: window });
      const outcome = compareProofRows(withSyntheticUnit(reference), { staged, expected: window });
      expect(outcome.aligned).toBe(false);
      expect(outcome.differences).toEqual([
        { kind: 'field_mismatch', key: key(firstRow), field: 'quantity', excel: 70, api: 65 },
        { kind: 'field_mismatch', key: key(firstRow), field: 'status', excel: '进行中', api: '已取消' },
        { kind: 'field_mismatch', key: key(secondRow), field: 'unit', excel: '个', api: '箱' },
        { kind: 'missing_from_api', key: key(thirdRow) },
        { kind: 'unexpected_from_api', key: JSON.stringify(['PO20261129002004', '0000000000104', thirdRow.name]) },
      ]);
      expect(outcome.apiTotalsByUnit).toEqual({ 个: 80, 箱: 20 });
      expect(outcome.excelTotalsByUnit).toEqual({ 个: 100 });
    } finally {
      await endpoint.close();
    }
  });
});

it('出现非同期页、游标重复或同一外部 ID 内容冲突时无法得到可对账结果', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'sw-procurement-api-invalid-'));
  const endpoint = await serve([
    supply({ rows: [firstRow], nextCursor: null, period: { ...window, through: '2026-11-28' } }),
    supply({ rows: [firstRow], nextCursor: null, period: { ...window, scope: 'synthetic-other-factory' } }),
    supply({ rows: [firstRow], nextCursor: 'repeat' }),
    supply({ cursor: 'repeat', rows: [firstRow], nextCursor: 'repeat' }),
    supply({ rows: [firstRow], nextCursor: 'other-snapshot' }),
    supply({ cursor: 'other-snapshot', rows: [secondRow, thirdRow], nextCursor: null, snapshot: 'synthetic-new-snapshot' }),
    supply({ rows: [firstRow, { ...firstRow, version: '8' }, secondRow, thirdRow], nextCursor: null }),
    supply({ rows: [firstRow, { ...firstRow, quantity: 1 }, secondRow, thirdRow], nextCursor: null }),
  ]);
  const input = { endpoint: endpoint.url, expected: window };
  const invalidWindow = join(directory, 'period.json');
  const duplicateCursor = join(directory, 'cursor.json');
  try {
    await expect(pullProofPages({ ...input, journal: invalidWindow })).rejects.toThrow('SCOPE_OR_PERIOD_MISMATCH');
    expect(await readProofJournal(invalidWindow)).toEqual([]);
    await expect(pullProofPages({ ...input, journal: invalidWindow })).rejects.toThrow('SCOPE_OR_PERIOD_MISMATCH');
    expect(await readProofJournal(invalidWindow)).toEqual([]);
    await expect(pullProofPages({ ...input, journal: duplicateCursor })).rejects.toThrow('PAGINATION_CYCLE');
    expect((await readProofJournal(duplicateCursor)).map(({ cursor }) => cursor)).toEqual([null]);
    const changedSnapshot = join(directory, 'snapshot.json');
    await expect(pullProofPages({ ...input, journal: changedSnapshot })).rejects.toThrow('SNAPSHOT_CHANGED');
    expect((await readProofJournal(changedSnapshot)).map(({ cursor }) => cursor)).toEqual([null]);
    const versions = await pullProofPages({ ...input, journal: join(directory, 'versions.json') });
    expect(() => compareProofRows(rows, { staged: versions, expected: window })).toThrow('CONFLICTING_EXTERNAL_ROW');
    const conflict = await pullProofPages({ ...input, journal: join(directory, 'conflict.json') });
    expect(() => compareProofRows(rows, { staged: conflict, expected: window })).toThrow('CONFLICTING_EXTERNAL_ROW');
  } finally {
    await endpoint.close();
    await rm(directory, { recursive: true, force: true });
  }
});

async function withPublishedWorkbook(run: (input: {
  readonly reference: readonly ProofRow[]; readonly journal: string; readonly offline: OfflineReceipt;
}) => Promise<void>) {
  const directory = await mkdtemp(join(tmpdir(), 'sw-procurement-api-reference-'));
  const { app, handle, close } = await openProcurementImport();
  try {
    const api = await procurementImportClient(app, handle);
    const xlsx = Buffer.from(workbook());
    const batch = await api.upload('synthetic-procurement-api-reconciliation.xlsx', xlsx);
    const committed = await api.commit(batch);
    expect(committed.statusCode, committed.body).toBe(200);
    const receipt = ImportBatchSummarySchema.parse(committed.json());
    expect(['committed', 'discarded']).toContain(receipt.status);
    const publishedId = receipt.procurementReplayOf ?? batch.id;
    const original = await app.inject({ url: `/api/v1/imports/${publishedId}`, headers: { cookie: api.cookie } });
    expect(original.statusCode, original.body).toBe(200);
    const sha256 = createHash('sha256').update(xlsx).digest('hex');
    expect(ImportBatchSummarySchema.parse(original.json())).toMatchObject({ status: 'committed', file: { sha256 } });
    const originalReceipt = await app.inject({ url: `/api/v1/imports/${publishedId}/rows`, headers: { cookie: api.cookie } });
    expect(originalReceipt.statusCode, originalReceipt.body).toBe(200);
    const originalRows = listResponseSchema(ImportRowViewSchema).parse(originalReceipt.json()).items;
    expect(originalRows.map(({ sheetName, rowNo }) => [sheetName, rowNo])).toEqual([2, 3, 4].map((rowNo) => [PO_MASTER_SHEET_NAME, rowNo]));
    expect(originalRows.map(({ targetId }) => targetId)).toEqual(Array.from({ length: 3 }, () => expect.any(String)));
    const reference = originalRows.map(({ parsed }) => fromExcel(parsed));
    const published = await publishedOrders(api);
    expect(published.rows).toEqual(expect.arrayContaining(rows.map((row) => expect.objectContaining({
      po: row.po, barcodeRaw: row.barcode, qtyOrdered: row.quantity, statusReported: row.status,
    }))));
    const imports = importBatchRepository(handle.db);
    const before = await imports.list();
    const readPages = async () => Promise.all([1, 2].map(async (page) => {
      const response = await app.inject({ url: `/api/v1/imports/${publishedId}/rows?page=${page}&pageSize=2`, headers: { cookie: api.cookie } });
      expect(response.statusCode, response.body).toBe(200);
      return response.json<unknown>();
    }));
    await run({ reference, journal: join(directory, 'raw-pages.json'),
      offline: { directory, workbook: xlsx, receipt: original.json<unknown>(), batchId: publishedId, readPages } });
    expect(await publishedOrders(api)).toEqual(published);
    expect(await imports.list()).toEqual(before);
  } finally {
    await close();
    await rm(directory, { recursive: true, force: true });
  }
}

async function publishedOrders(api: Awaited<ReturnType<typeof procurementImportClient>>) {
  const { items, page } = listResponseSchema(OrderLineRowSchema).parse(await api.lines('lane=finished'));
  return {
    count: page.total,
    rows: items.map(({ id, barcodeRaw, qtyOrdered, statusReported, po, stage, latestImportPresence }) => ({
      id, barcodeRaw, qtyOrdered, statusReported, po: po.poRaw, stage, latestImportPresence,
    })),
  };
}

function fromExcel(parsed: unknown): ProofRow {
  const value = parsedFields.parse(parsed);
  expect(value.oaSubmittedOn.value).toBe('2026-11-25');
  return {
    po: value.po.value.poNorm, barcode: value.barcodeRaw.value, name: value.nameRaw.value,
    quantity: value.qtyOrdered.value, status: value.statusReported.value,
    unit: null,
  };
}

function withSyntheticUnit(reference: readonly ProofRow[]): ProofRow[] {
  expect(syntheticUnitContract.period).toEqual(window);
  return reference.map((row) => ({ ...row, unit: syntheticUnitContract.unit }));
}

function workbook(): Uint8Array {
  const detail = rows.map((row, index) => {
    const values: Partial<Record<(typeof REQUIRED_COLUMNS)[number], string | number>> = {
      OA需求编号: `SYNTHETIC-${index + 1}`, 供应商: '合成采购供应商', 产品名称: row.name, 产品条码: row.barcode,
      订单数量: row.quantity, 采购订单号: row.po, OA提报时间: '2026-11-25', 状态: row.status,
    };
    return REQUIRED_COLUMNS.map((column) => values[column] ?? '');
  });
  return write({ sheets: [{ name: PO_MASTER_SHEET_NAME, rows: [REQUIRED_COLUMNS, ...detail] }] });
}

function key(row: ProofRow): string {
  return JSON.stringify([row.po, row.barcode, row.name]);
}

function supply({ cursor = null, rows, nextCursor, period = window, snapshot = demoSnapshotId }: {
  readonly cursor?: string | null; readonly rows: readonly ProofSourceRow[];
  readonly nextCursor: string | null; readonly period?: ProofPeriod; readonly snapshot?: string;
}): Answer {
  return { cursor, reply: { kind: 'page', body: { ...period, snapshot, nextCursor, rows } } };
}

async function serve(sequence: readonly Answer[]) {
  const requested: (string | null)[] = [];
  const server = createServer((request, response) => {
    const cursor = new URL(request.url ?? '/', 'http://127.0.0.1').searchParams.get('cursor');
    const answer = sequence[requested.length];
    requested.push(cursor);
    if (answer === undefined || answer.cursor !== cursor) {
      response.writeHead(400).end();
      return;
    }
    deliver(response, answer.reply);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('合成 API 未启动');
  return {
    url: new URL(`http://127.0.0.1:${address.port}/orders`), requested,
    async close() {
      const closing = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await closing;
    },
  };
}

function deliver(response: ServerResponse, reply: Answer['reply']): void {
  switch (reply.kind) {
    case 'limited': response.writeHead(429, { 'Retry-After': '1' }).end(); break;
    case 'timeout': break;
    case 'page': response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply.body)); break;
  }
}
