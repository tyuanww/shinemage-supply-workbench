import assert from 'node:assert/strict';
import { benchmarkTodayHttp } from './today-http.js';
import { checkBadge, checkInbox, checkUnassignedMovements, inboxUrl, load, readTodayResponses, requests, todayFixture, urls } from './today-load.js';
import { measurePostgres } from './metrics.js';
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
import { catalogScope } from '../../packages/persistence/src/queries/today/catalog-scope.js';
import { actor, commitWith, preview, previewRow } from '../../test/persistence/bulk-import-fixture.js';

const { buyer, accessCode, ownOrders, badgeLimitOrders, largeOrders } = todayFixture;
const otherBuyer = '0199f0a0-0000-7000-8000-000000000003';
const mediumOrders = 5000;
const clock = new FixedClock('2099-01-10T04:00:00.000Z');
const isHttpBenchmark = process.argv[2] === 'today-http';
assert.equal(process.argv.length, isHttpBenchmark ? 3 : 2, 'Use pnpm verify:scale or pnpm bench:today');
const socket = process.env.PGHOST;
const prefix = isHttpBenchmark ? 'bench-today' : 'scale';
assert.ok(socket && new RegExp(`^/tmp/sw-${prefix}\\.[A-Za-z0-9]{8}$`).test(socket), 'Use pnpm verify:scale or pnpm bench:today');
const handle = await createDb({ driver: 'pg', url: `postgresql://scale@localhost/scale?host=${encodeURIComponent(socket)}` });

function postgres(db: AppHandle['db']) {
  if (!('connect' in db.$client)) throw new Error('Expected pg');
  return db.$client;
}
const pool = postgres(handle.db);
const measure = measurePostgres(pool);

try {
  const check = await pool.query(`select inet_server_addr() is null and current_setting('listen_addresses') = ''
    and current_setting('data_directory') = $1 and current_database() = 'scale' as isolated`, [socket + '/db']);
  assert.equal(check.rows[0]?.isolated, true);
  await handle.exec('create extension pg_stat_statements');
  await migrate(handle);
  await seed(handle.exec);
  if (isHttpBenchmark) {
    await orders(buyer, { first: 1, last: ownOrders });
    const app = await buildTodayApp();
    try {
      await benchmarkTodayHttp({ app, measure });
    } finally {
      await app.close();
    }
  } else {
    await checkToday();
    await checkDecisions();
    await checkConfirmation();
  }
} finally {
  await handle.close();
}

function buildTodayApp() {
  const timeZone = 'Asia/Shanghai';
  const api = composeToday({ db: handle.db, timeZone, clock });
  return buildHttpApp({
    auth: devAuth({ directory: userDirectory(handle.db), accessCode, secret: 'synthetic'.repeat(8) }),
    register: (server) => registerTodayRoutes(server, api),
  });
}

async function checkToday() {
  const app = await buildTodayApp();
  try {
    const login = await app.inject({ method: 'POST', url: '/api/v1/auth/dev/login', payload: { userId: buyer, accessCode } });
    assert.equal(login.statusCode, 200);
    const raw = login.headers['set-cookie'];
    const cookie = (Array.isArray(raw) ? raw[0] : raw)?.split(';')[0];
    assert.ok(cookie);
    const read = (url: string) => request(app, { url, cookie });
    await orders(buyer, { first: 1, last: badgeLimitOrders });
    await checkBadge(read, { measure, label: 'today-badge-500' });
    await orders(buyer, { first: badgeLimitOrders + 1, last: ownOrders });
    const expected = await readTodayResponses(read);
    const inbox = await read(inboxUrl);
    const large = await checkGrowth(() => load({ read, expected, pool }));
    await checkBadge(read, { measure, label: 'today-badge-1000' });
    await checkInbox(read, { measure, expected: inbox });
    const history = await checkHistory(read);
    const clusteredPersonal = await read(urls[1]);
    await interleaveBuyers();
    const mixed = await measureHistory(read, 'today-interleaved');
    checkTodayCosts({ large, history, mixed });
    await checkBadge(read, { measure, label: 'today-badge-interleaved' });
    await interleaveBuyers();
    await checkUnassigned(read, clusteredPersonal);
    await checkUnassignedMovements(read, { pool, measure, otherBuyer, largeOrders });
  } finally {
    await app.close();
  }
}

type Sample = Awaited<ReturnType<typeof measure>>;

function checkTodayCosts({ large, history, mixed }: Readonly<Record<'large' | 'history' | 'mixed', Sample>>) {
  for (const sample of [large, history, mixed]) {
    assert.ok(sample.calls <= 11 * requests, sample.label + ': too many SQL calls per request');
    assert.equal(sample.follow_up_seq_rows, 0, sample.label + ': sequential scan of follow-up history');
  }
  for (const sample of [large, history]) {
    assert.equal(sample.seq_rows, 0, sample.label + ': sequential scan for clustered orders');
  }
  assert.ok(large.shared_blocks <= 2 * ownOrders * requests, 'too many shared block accesses');
  assert.ok(history.shared_blocks <= 7 * ownOrders * requests, 'too many shared block accesses with long history');
  assert.ok(mixed.shared_blocks <= 11 * ownOrders * requests, 'too many shared block accesses for interleaved orders');
  assert.ok(mixed.seq_rows <= 2.5 * (ownOrders + largeOrders) * requests, 'too many sequentially scanned rows for interleaved orders');
  assert.equal(mixed.rows, history.rows);
  assert.ok(large.rows <= 4 * ownOrders * requests, 'too many returned rows');
  assert.ok(history.rows <= 5 * ownOrders * requests, 'too many returned rows with long history');
}

async function checkGrowth(run: () => Promise<void>) {
  const small = await measure('today-' + ownOrders, run);
  assert.ok(small.shared_blocks <= 80 * requests, 'too many shared block accesses for single-buyer orders');
  await orders(otherBuyer, { first: 1, last: mediumOrders });
  const medium = await measure(small.label + '+' + mediumOrders, run);
  await orders(otherBuyer, { first: mediumOrders + 1, last: largeOrders });
  const large = await measure(small.label + '+' + largeOrders, run);
  for (const { calls, rows } of [medium, large]) {
    assert.equal(calls, small.calls);
    assert.equal(rows, small.rows);
  }
  return large;
}

async function checkHistory(read: (url: string) => Promise<string>) {
  await handle.exec(`
    insert into follow_ups(id,created_at,updated_at,order_line_id,batch_id,kind,text,reminder,created_by)
    select 'history-' || n || '-' || b.id, stamp, stamp, b.order_line_id, b.id,
      case when n%3 = 0 then 'promise' else 'message' end, '跟进 ' || n,
      case when n = 3 then '{"nextAt":"2099-01-11T03:00:00.000Z"}'::jsonb
        when n = 6 and right(b.id, 1) in ('0','2','4','6','8') then '{"nextAt":null}'::jsonb end,
      l.buyer_user_id
    from delivery_batches b join order_lines l on l.id = b.order_line_id
    cross join (select n, timestamptz '2099-01-02 03:00:00+00' + n * interval '1 minute' as stamp
      from generate_series(1,12) n) history
    where l.buyer_user_id = '${buyer}' or right(b.id, 1) = '0';
    analyze follow_ups`);
  return measureHistory(read, 'today-long-history');
}

async function interleaveBuyers() {
  // 本人偶数行和另一采购每十行中的最后一行都撤销过提醒，互换归属后仍能比较长历史成本。
  const swapped = await pool.query(`
    with swapped as (
      update order_lines set buyer_user_id = case when buyer_user_id = $1 then $2 else $1 end
      where id in (
        select $1 || '-' || (n * 2) from generate_series(1, $3::int) n
        union all
        select $2 || '-' || (n * 10) from generate_series(1, $3::int) n
      ) returning id, buyer_user_id
    )
    update exceptions e set opened_by = s.buyer_user_id from swapped s where e.order_line_id = s.id`,
    [buyer, otherBuyer, ownOrders / 2]);
  assert.equal(swapped.rowCount, ownOrders);
  await handle.exec('analyze order_lines; analyze exceptions');
}

async function checkUnassigned(read: (url: string) => Promise<string>, expected: string) {
  // 禁用自动清理，保留批量取消分派留下的旧索引项。
  await handle.exec('alter table order_lines set (autovacuum_enabled = false)');
  const released = await pool.query('update order_lines set buyer_user_id = null where buyer_user_id = $1', [otherBuyer]);
  assert.equal(released.rowCount, largeOrders);
  await handle.exec('analyze order_lines');
  const sample = await measure('personal-unassigned', async () => {
    assert.equal(await read(urls[1]) === expected, true, 'unassigned orders changed personal work');
  });
  assert.equal(sample.seq_rows, 0, 'sequential scan for unassigned orders');
  const mine = await measure('mine-unassigned', async () => {
    const { lines } = await catalogScope(handle.db, {
      kind: 'mine', buyerScope: 'mine', actorId: buyer, includeReview: false, includePending: false,
    });
    assert.equal(lines.length, ownOrders + largeOrders);
    assert.equal(lines.filter((line) => line.buyerUserId === null).length, largeOrders);
  });
  await checkInbox(read, { measure, unassigned: largeOrders });
  await checkBadge(read, { measure, label: 'today-badge-unassigned' });
  assert.ok(mine.order_line_index_entries <= ownOrders, 'too many order line index entries after unassignment');
}

async function measureHistory(read: (url: string) => Promise<string>, label: string) {
  const expected = await Promise.all(urls.map(read));
  const today = TodayPageResponseSchema.parse(JSON.parse(expected[0] ?? ''));
  const personal = PersonalTodayResponseSchema.parse(JSON.parse(expected[1] ?? ''));
  assert.deepEqual(personal.counts, { pending: ownOrders / 2, scheduled: ownOrders / 2 });
  for (const page of [today, personal]) {
    assert.equal(page.items.length, 50);
    for (const { batch } of page.items) {
      assert.equal(batch?.latestFollowUp?.text, '跟进 11');
      assert.equal(batch?.latestPromise?.text, '跟进 12');
    }
  }
  return measure(label, () => load({ read, expected, pool }));
}

async function request(app: HttpApp, { url, cookie }: { url: string; cookie: string }) {
  const response = await app.inject({ url, headers: { cookie } });
  assert.equal(response.statusCode, 200);
  return response.body;
}

async function orders(owner: string, { first, last }: { first: number; last: number }) {
  await handle.exec(`
    insert into purchase_orders(id,created_at,updated_at,po_raw,po_format,related_po_raws,lane)
    select '${owner}-'||n,now(),now(),'PO-'||n,'OTHER','{}','finished' from generate_series(${first},${last}) n;
    insert into order_lines(id,created_at,updated_at,purchase_order_id,lane,name_raw,qty_ordered,unit,buyer_user_id,
      receiver_party_id,origin,missing_in_latest_import,latest_import_presence,stage,stage_changed_at)
    select '${owner}-'||n,now(),now(),'${owner}-'||n,'finished','合成订单 '||n,100,'件','${owner}',
      '0199f0a0-0000-7000-8000-000000000010','manual',false,'not_applicable','awaiting_shipment',now() from generate_series(${first},${last}) n;
    with added as (
      insert into delivery_batches(id,created_at,updated_at,order_line_id,seq,planned_qty,planned_unit,receiver_party_id,
        date_buyer_confirmed,first_confirmed_date,status,status_changed_at,origin)
      select '${owner}-'||n,now(),now(),'${owner}-'||n,1,100,'件','0199f0a0-0000-7000-8000-000000000010',
        '2099-01-01','2099-01-01','confirmed',now(),'manual' from generate_series(${first},${last}) n
      returning id, order_line_id
    ), followed as (
      insert into follow_ups(id,created_at,updated_at,order_line_id,batch_id,kind,text,created_by)
      select 'follow-'||id,'2099-01-01','2099-01-01',order_line_id,id,'message','合成跟进','${owner}' from added
    )
    insert into exceptions(id,created_at,updated_at,order_line_id,batch_id,type,note,status,opened_by)
    select 'issue-'||id,now(),now(),order_line_id,id,'quality','合成异常','open','${owner}' from added;
    analyze`);
  const inserted = await pool.query('select count(*)::int as total from order_lines where buyer_user_id = $1', [owner]);
  assert.equal(inserted.rows[0]?.total, last);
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
    assert.equal(stats.snapshots, isFactory ? 0 : indices.length, scenario + ' snapshot count');
    assert.equal(stats.version_checks, 0, scenario + ' scalar version checks');
    assert.equal(stats.version_batches, isFactory ? 0 : 1, scenario + ' version batch count');
    assert.ok(stats.calls <= 32, scenario);
    assert.equal((await imports.get(batch.id)).status, 'committed');
    const sql = isFactory ? 'select count(*)::int as n from factory_shipment_rows'
      : `select count(*)::int as n from products where sku_name like '${scenario}-%'`;
    assert.equal((await pool.query(sql)).rows[0]?.n, indices.length);
    if (!isFactory) {
      const rows = await imports.listRows(batch.id);
      assert.equal(rows.length, indices.length);
      assert.ok(rows.every((row) => row.action === scenario));
      await checkVersions(scenario === 'create' ? 1 : 2, indices.length);
    }
  }
}

async function checkVersions(expectedVersions: number, products: number) {
  const result = await pool.query(`
    with history as (
      select v.*, p.barcode_raw,
        (case v.version when 1 then 'create-' when 2 then 'update-' end) || split_part(p.barcode_raw, '-', 2) as expected
      from product_archive_versions v join products p on p.id = v.product_id
      where p.barcode_raw like 'bulk-%'
    )
    select version, count(*)::int as total, count(distinct transaction_id)::int as transactions,
      count(*) filter (where source = 'import' and actor_id = $1
        and snapshot->>'barcodeRaw' = barcode_raw and snapshot->>'skuName' = expected
        and jsonb_array_length(snapshot->'images') = 1 and snapshot#>>'{images,0,slot}' = 'inner'
        and snapshot#>>'{images,0,fileId}' = expected)::int as matching
    from history group by version order by version`, [actor.id]);
  assert.deepEqual(result.rows, Array.from({ length: expectedVersions }, (_, i) => ({
    version: i + 1, total: products, transactions: 1, matching: products,
  })));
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
