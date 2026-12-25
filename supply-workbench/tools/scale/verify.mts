import assert from 'node:assert/strict';
import { composeToday } from '../../apps/server/src/composition/today.js';
import { buildHttpApp, type HttpApp } from '../../apps/server/src/http/app.js';
import { registerTodayRoutes } from '../../apps/server/src/http/today/routes.js';
import { makeSaveImportDecisions } from '../../packages/application/src/imports/use-cases/save-import-decisions.js';
import { devAuth } from '../../packages/auth/src/index.js';
import { PersonalTodayResponseSchema, TodayPageResponseSchema } from '../../packages/contracts/src/today-views.js';
import {
  auditRepository, createDb, createUnitOfWork, importBatchRepository, migrate, requireDatabase, seed, userDirectory,
  type AppHandle,
} from '../../packages/persistence/src/index.js';
import { FixedClock } from '../../packages/testkit/src/index.js';
import { actor, commitWith, preview, previewRow } from '../../test/persistence/bulk-import-fixture.js';

const buyer = '0199f0a0-0000-7000-8000-000000000002';
const other = '0199f0a0-0000-7000-8000-000000000003';
const clock = new FixedClock('2099-01-10T04:00:00.000Z');
const urls = [
  '/api/v1/today?scope=mine&includePending=true&pageSize=50&page=1&reasons=unshipped',
  '/api/v1/today/personal?page=1&pageSize=50',
] as const;
const workers = 12;
const requests = 120;
const socket = process.env.PGHOST;
assert.ok(socket && /^\/tmp\/sw-scale\.[A-Za-z0-9]{8}$/.test(socket), 'Run pnpm verify:scale');
const handle = await createDb({ driver: 'pg', url: `postgresql://scale@localhost/scale?host=${encodeURIComponent(socket)}` });

function postgres(db: AppHandle['db']) {
  if (!('connect' in db.$client)) throw new Error('Expected pg');
  return db.$client;
}
const pool = postgres(handle.db);

try {
  const check = await pool.query(`select inet_server_addr() is null and current_setting('listen_addresses') = ''
    and current_setting('data_directory') = $1 and current_database() = 'scale' as isolated`, [socket + '/db']);
  assert.equal(check.rows[0]?.isolated, true);
  await handle.exec('create extension pg_stat_statements');
  await migrate(handle);
  await seed(handle.exec);
  await checkToday();
  await checkDecisions();
  await checkConfirmation();
} finally {
  await handle.close();
}

async function measure(label: string, work: () => Promise<void>) {
  await handle.exec('select pg_stat_statements_reset()');
  const start = performance.now();
  await work();
  const ms = Math.round(performance.now() - start);
  const result = await pool.query<{ calls: number; version_checks: number; rows: number; exec_ms: number; temp_blocks: number; shared_blocks: number }>(`
    select (sum(calls) filter (where query !~* '^select record_product_archive_version'))::int as calls,
      coalesce(sum(calls) filter (where query ~* '^select record_product_archive_version'), 0)::int as version_checks,
      sum(rows)::int as rows, round(sum(total_exec_time))::int as exec_ms,
      sum(shared_blks_hit + shared_blks_read)::int as shared_blocks, sum(temp_blks_written)::int as temp_blocks
    from pg_stat_statements where dbid = (select oid from pg_database where datname = current_database())
      and query !~* '^select pg_stat_statements_reset' and toplevel`);
  const stats = result.rows[0];
  assert.ok(stats && stats.calls > 0 && stats.rows > 0);
  console.log(JSON.stringify({ label, ms, ...stats }));
  return stats;
}

async function checkToday() {
  const timeZone = 'Asia/Shanghai';
  const api = composeToday({ db: handle.db, timeZone, clock });
  const app = await buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode: 'test', secret: 'synthetic'.repeat(8) }),
    register: (server) => registerTodayRoutes(server, api),
  });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/dev/login', payload: { userId: buyer, accessCode: 'test' } });
    assert.equal(login.statusCode, 200);
    const raw = login.headers['set-cookie'];
    const cookie = (Array.isArray(raw) ? raw[0] : raw)?.split(';')[0];
    assert.ok(cookie);
    await orders(buyer, 500);
    const read = (url: string) => request(app, { url, cookie });
    const expected = await Promise.all(urls.map(read));
    const today = TodayPageResponseSchema.parse(JSON.parse(expected[0] ?? ''));
    const personal = PersonalTodayResponseSchema.parse(JSON.parse(expected[1] ?? ''));
    assert.deepEqual([today.paging.total, personal.total, today.items.length, personal.items.length], [500, 500, 50, 50]);
    const run = () => load(read, expected);
    const small = await measure('today-500', run);
    await orders(other, 5000);
    const large = await measure('today-500+5000', run);
    assert.equal(large.calls, small.calls);
    assert.equal(large.rows, small.rows);
  } finally {
    await app.close();
  }
}

async function request(app: HttpApp, { url, cookie }: { url: string; cookie: string }) {
  const response = await app.inject({ url, headers: { cookie } });
  assert.equal(response.statusCode, 200);
  return response.body;
}

async function load(read: (url: string) => Promise<string>, expected: readonly string[]) {
  const latency: number[] = [];
  const started = performance.now();
  let peakRss = 0;
  let peakHeap = 0;
  let waiting = 0;
  let next = 0;
  async function worker() {
    while (next < requests) {
      const index = next++ % urls.length;
      const url = urls[index];
      assert.ok(url);
      const start = performance.now();
      const body = await read(url);
      latency.push(performance.now() - start);
      assert.equal(body === expected[index], true, url);
      const memory = process.memoryUsage();
      peakRss = Math.max(peakRss, memory.rss);
      peakHeap = Math.max(peakHeap, memory.heapUsed);
      waiting = Math.max(waiting, pool.waitingCount);
    }
  }
  const results = await Promise.allSettled(Array.from({ length: workers }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.equal(latency.length, requests);
  latency.sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(latency[Math.ceil(p * requests) - 1] ?? 0);
  const rps = Math.round(requests * 1000 / (performance.now() - started));
  console.log(JSON.stringify({ workers, requests, rps, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), peakRss, peakHeap, waiting }));
}

async function orders(owner: string, count: number) {
  await handle.exec(`
    insert into purchase_orders(id,created_at,updated_at,po_raw,po_format,related_po_raws,lane)
    select '${owner}-'||n,now(),now(),'PO-'||n,'OTHER','{}','finished' from generate_series(1,${count}) n;
    insert into order_lines(id,created_at,updated_at,purchase_order_id,lane,name_raw,qty_ordered,unit,buyer_user_id,
      receiver_party_id,origin,missing_in_latest_import,latest_import_presence,stage,stage_changed_at)
    select '${owner}-'||n,now(),now(),'${owner}-'||n,'finished','合成订单 '||n,100,'件','${owner}',
      '0199f0a0-0000-7000-8000-000000000010','manual',false,'not_applicable','awaiting_shipment',now() from generate_series(1,${count}) n;
    insert into delivery_batches(id,created_at,updated_at,order_line_id,seq,planned_qty,planned_unit,receiver_party_id,
      date_buyer_confirmed,first_confirmed_date,status,status_changed_at,origin)
    select '${owner}-'||n,now(),now(),'${owner}-'||n,1,100,'件','0199f0a0-0000-7000-8000-000000000010',
      '2099-01-01','2099-01-01','confirmed',now(),'manual' from generate_series(1,${count}) n;
    insert into follow_ups(id,created_at,updated_at,order_line_id,batch_id,kind,text,created_by)
    select 'follow-'||id,now(),now(),order_line_id,id,'message','合成跟进','${owner}'
    from delivery_batches where id like '${owner}-%';
    insert into exceptions(id,created_at,updated_at,order_line_id,batch_id,type,note,status,opened_by)
    select 'issue-'||id,now(),now(),order_line_id,id,'quality','合成异常','open','${owner}'
    from delivery_batches where id like '${owner}-%';
    analyze`);
}

async function checkDecisions() {
  const uow = createUnitOfWork(handle.db, (tx) => {
    const db = requireDatabase(tx);
    return { imports: importBatchRepository(db), audit: auditRepository(db) };
  });
  const save = makeSaveImportDecisions({ uow, clock });
  await handle.exec(`
    insert into import_batches(id,created_at,updated_at,file_id,template,file_meta,created_by,status,stats,decisions)
    values('scale',now(),now(),'scale','po-master-v1','{}','${actor.id}','parsed','{}','{}');
    insert into import_rows(id,import_batch_id,sheet_name,row_no,raw,parsed,issues,action)
    select 'scale-'||n,'scale','采购',n,'{}','{}','[]','conflict' from generate_series(1,5000)n`);
  const patch = (ids: number[], expectedRevision: number) => save({
    importBatchId: 'scale', expectedRevision,
    decisions: { issueDecisions: {}, conflictResolutions: [], rowSkips: ids.map((n) => ({ rowId: 'scale-' + n, reason: '合成跳过' })) },
  }, actor);
  await patch(Array.from({ length: 1000 }, (_, i) => i + 1), 0);
  await measure('decide-1-of-5000', async () => { await patch([1001], 1); });
  const detail = await pool.query(`select sum(rows)::int as affected from pg_stat_statements
    where query like '%"import_rows"%' and toplevel`);
  assert.equal(detail.rows[0]?.affected, 1);
  const saved = await pool.query("select count(*)::int as skips from import_rows where import_batch_id='scale' and action='skip'");
  assert.equal(saved.rows[0]?.skips, 1001);
}

async function checkConfirmation() {
  const imports = importBatchRepository(handle.db);
  const commit = commitWith(handle.db);
  const indices = Array.from({ length: 501 }, (_, i) => i + 2);
  for (const scenario of ['factory', 'create', 'update']) {
    const isFactory = scenario === 'factory';
    const fileMeta = isFactory ? {} : { images: indices.map((rowNo) => ({ rowNo, slot: 'inner', sha256: scenario + '-' + rowNo })) };
    const batch = preview(scenario, { template: isFactory ? 'factory-progress-v1' : 'product-archive-v1', fileMeta });
    await imports.save(batch);
    await imports.saveRows(indices.map((rowNo) => previewRow(batch, {
      rowNo, sheetName: isFactory ? '成品出货明细' : '样品档案',
      parsed: isFactory ? { fingerprint: 'shipment-' + rowNo, qty: cell('12') } : product(rowNo, scenario),
    })));
    const stats = await measure(scenario, async () => { await commit(batch); });
    assert.ok(stats.version_checks <= indices.length * 3);
    assert.ok(stats.calls <= 32, scenario);
    assert.equal((await imports.get(batch.id)).status, 'committed');
    const sql = isFactory ? 'select count(*)::int as n from factory_shipment_rows'
      : `select count(*)::int as n from products where sku_name like '${scenario}-%'`;
    assert.equal((await pool.query(sql)).rows[0]?.n, indices.length);
    if (!isFactory) {
      const rows = await imports.listRows(batch.id);
      assert.equal(rows.length, indices.length);
      assert.ok(rows.every((row) => row.action === scenario));
      const versions = await pool.query(`select count(*)::int as n from product_archive_versions
        where version = $1 and source = 'import' and snapshot->>'skuName' like $2`, [scenario === 'create' ? 1 : 2, scenario + '-%']);
      assert.equal(versions.rows[0]?.n, indices.length);
    }
  }
}

function cell(value: string | null) {
  return { raw: value, value };
}

function product(n: number, scenario: string) {
  return {
    filingName: cell('合成备案'), filingNo: cell(null), skuName: cell(scenario + '-' + n), barcodeRaw: cell('bulk-' + n),
    netContent: cell('25g'), casePack: cell(null), outerSize: cell(null), contactNameRaw: cell('联系人-' + scenario + n),
  };
}
