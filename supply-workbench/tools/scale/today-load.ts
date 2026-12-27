import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type { measurePostgres } from './metrics.js';
import { PersonalTodayResponseSchema, TodayBadgeSchema, TodayPageResponseSchema } from '../../packages/contracts/src/today-views.js';

export const todayFixture = { buyer: '0199f0a0-0000-7000-8000-000000000002', accessCode: 'test', ownOrders: 500, badgeLimitOrders: 250, largeOrders: 50000 };

export const inboxUrl = '/api/v1/today?scope=mine&includePending=true&inbox=today&page=1&pageSize=10';
export const urls = [
  '/api/v1/today?scope=mine&includePending=true&pageSize=50&page=1&reasons=unshipped',
  '/api/v1/today/personal?page=1&pageSize=50',
] as const;
const workers = 12;
export const requests = 120;

type Read = (url: string) => Promise<string>;
type Workload = { readonly read: Read; readonly expected: readonly string[] };

export async function readTodayResponses(read: Read) {
  const expected = await Promise.all(urls.map(read));
  const today = TodayPageResponseSchema.parse(JSON.parse(expected[0] ?? ''));
  const personal = PersonalTodayResponseSchema.parse(JSON.parse(expected[1] ?? ''));
  const { ownOrders } = todayFixture;
  assert.deepEqual([today.paging.total, personal.total, today.items.length, personal.items.length], [ownOrders, ownOrders, 50, 50]);
  return expected;
}

const { ownOrders, badgeLimitOrders, largeOrders } = todayFixture;
const overflowItems = 2 * badgeLimitOrders + 1;
const badgeLoads = {
  'today-badge-500': { urgent: 2 * badgeLimitOrders, rows: 2 * badgeLimitOrders, blocks: undefined, isIndexed: false },
  'today-badge-1000': { urgent: null, rows: 2 * ownOrders, blocks: 2 * ownOrders, isIndexed: true },
  'today-badge-interleaved': { urgent: null, rows: 3 * ownOrders, blocks: 10 * ownOrders, isIndexed: true },
  'today-badge-unassigned': { urgent: null, rows: 3 * ownOrders + overflowItems, blocks: 20_000, isIndexed: false },
  'today-badge-missing-notes': { urgent: null, rows: 3 * ownOrders + 2 * overflowItems, blocks: largeOrders, isIndexed: false },
  'today-badge-received': { urgent: null, rows: 3 * ownOrders + 1, blocks: largeOrders, isIndexed: false },
};

export async function checkBadge(read: Read, { measure, label }: {
  readonly measure: ReturnType<typeof measurePostgres>;
  readonly label: keyof typeof badgeLoads;
}) {
  const { urgent, rows, blocks, isIndexed } = badgeLoads[label];
  const sample = await measure(label, async () => {
    const badge = TodayBadgeSchema.parse(JSON.parse(await read('/api/v1/today/badge')));
    assert.deepEqual(badge, { scope: 'mine', urgent });
  });
  assert.ok(sample.calls <= 10, label + ': too many SQL calls');
  assert.ok(sample.rows <= rows + 10, label + ': too many rows returned');
  assert.ok(sample.temp_blocks <= 512, label + ': too many temporary blocks written');
  if (isIndexed) assert.equal(sample.seq_rows, 0, label + ': sequential scan for badge');
  if (blocks !== undefined) assert.ok(sample.shared_blocks <= blocks, label + ': too many shared block accesses');
}

type UnassignedLoad =
  | { readonly label?: 'inbox-sparse' | 'inbox-sparse-repeat' | 'inbox-sparse-group' | 'inbox-stale-unassigned'; readonly unassigned: number }
  | { readonly label: 'inbox-legacy-movements' | 'inbox-settled' | 'inbox-missing-notes' | 'inbox-received' | 'inbox-mixed-history' | 'inbox-split';
      readonly unassigned: number; readonly movementRows: number };

export async function checkInbox(read: Read, scenario: { readonly measure: ReturnType<typeof measurePostgres> } & (
  | { readonly expected: string }
  | UnassignedLoad
)) {
  const isClustered = 'expected' in scenario;
  const label = isClustered ? 'inbox-clustered' : scenario.label ?? 'inbox-unassigned';
  const sample = await scenario.measure(label, async () => {
    const body = await read(inboxUrl);
    if (isClustered) assert.equal(body === scenario.expected, true, 'other buyers changed the inbox');
    const { paging, items } = TodayPageResponseSchema.parse(JSON.parse(body));
    const scheduled = isClustered ? 0 : todayFixture.ownOrders / 2;
    const today = 2 * todayFixture.ownOrders - scheduled;
    assert.deepEqual(paging.inboxCounts, { today, scheduled, unassigned: isClustered ? 0 : scenario.unassigned });
    assert.equal(paging.total, today);
    assert.equal(items.length, 10);
  });
  assert.ok(sample.calls <= 12, label + ': too many SQL calls');
  assert.ok(sample.rows <= 6 * todayFixture.ownOrders, label + ': too many rows returned');
  const movementBudget = 'movementRows' in scenario ? scenario.movementRows : 0;
  assert.ok(sample.movement_seq_rows <= movementBudget, label + ': too many sequential reads of shipment or receipt history');
  if (isClustered) {
    assert.equal(sample.movement_calls, 1, 'empty unassigned queue should only read fulfillment once');
    assert.equal(sample.seq_rows, 0, 'sequential scan for inbox with clustered orders');
    assert.ok(sample.shared_blocks <= 2 * todayFixture.ownOrders, 'too many shared block accesses for inbox');
  } else {
    assert.equal(sample.temp_blocks, 0, label + ': unassigned summary spilled to disk');
    assert.ok(sample.shared_blocks <= inboxBudget(label, movementBudget), label + ': too many shared block accesses');
  }
  return sample;
}

function inboxBudget(label: string, movementRows: number) {
  if (label === 'inbox-stale-unassigned') return 12_000;
  if (label === 'inbox-legacy-movements') return 20_000;
  return movementRows > 0 ? 75_000 : 10_000;
}

type MovementLoad = {
  readonly pool: Parameters<typeof measurePostgres>[0];
  readonly measure: ReturnType<typeof measurePostgres>;
  readonly otherBuyer: string;
  readonly largeOrders: number;
};

export async function checkUnassignedMovements(read: Read, scenario: MovementLoad) {
  const { pool, measure, otherBuyer, largeOrders } = scenario;
  const restored = await pool.query('update order_lines set buyer_user_id = $1 where buyer_user_id is null and id <> $2',
    [otherBuyer, otherBuyer + '-1']);
  assert.equal(restored.rowCount, largeOrders - 1);
  await pool.query(`
    insert into shipments(id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by)
    select id, now(), now(), id, 100, '2099-01-01', 'manual', '${otherBuyer}' from order_lines where buyer_user_id = '${otherBuyer}';
    insert into receipts(id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by)
    select id, now(), now(), id, 100, '2099-01-02', 'normal', 'manual', '${otherBuyer}' from order_lines where buyer_user_id = '${otherBuyer}';
    analyze order_lines; analyze shipments; analyze receipts`);
  const first = await checkInbox(read, { measure, unassigned: 1, label: 'inbox-sparse' });
  const repeat = await checkInbox(read, { measure, unassigned: 1, label: 'inbox-sparse-repeat' });
  const activeEntries = 6 * todayFixture.ownOrders;
  assert.ok(first.order_line_index_entries <= largeOrders + activeEntries, 'repeated probes of obsolete buyer index entries');
  assert.ok(repeat.order_line_index_entries <= activeEntries, 'sparse inbox revisited obsolete buyer index entries');

  const groupSize = 129;
  const grouped = await pool.query(`update order_lines set buyer_user_id = null
    where buyer_user_id = $1 and id in (select $1 || '-' || n from generate_series(2, $2::int) n)`, [otherBuyer, groupSize]);
  assert.equal(grouped.rowCount, groupSize - 1);
  await pool.query('analyze order_lines');
  await checkInbox(read, { measure, unassigned: groupSize, label: 'inbox-sparse-group' });

  const released = await pool.query('update order_lines set buyer_user_id = null where buyer_user_id = $1', [otherBuyer]);
  assert.equal(released.rowCount, largeOrders - groupSize);
  await pool.query('analyze order_lines');
  const movements = largeOrders - 1;
  await checkInbox(read, { measure, unassigned: largeOrders, label: 'inbox-legacy-movements', movementRows: 2 * movements });

  await checkSettledBatches(read, scenario);
  await checkSplitBatches(read, scenario);

  const assigned = await pool.query('update order_lines set buyer_user_id = $1 where buyer_user_id is null and id <> $2',
    [otherBuyer, otherBuyer + '-1']);
  assert.equal(assigned.rowCount, largeOrders - 1);
  const stats = await pool.query<{ null_frac: number }>(`select null_frac from pg_catalog.pg_stats
    where schemaname = current_schema() and tablename = 'order_lines' and attname = 'buyer_user_id' and not inherited`);
  assert.ok((stats.rows[0]?.null_frac ?? 0) > 0.5, 'expected stale statistics for unassigned orders');
  const stale = await checkInbox(read, { measure, unassigned: 1, label: 'inbox-stale-unassigned' });
  assert.equal(stale.seq_rows, 0, 'stale statistics caused a sequential scan of orders');

  await checkOwnerMovements(read, scenario);
  await checkSparseBadge(read, scenario);
}

async function checkSparseBadge(read: Read, { pool, measure, otherBuyer }: MovementLoad) {
  const { buyer, ownOrders } = todayFixture;
  await pool.query(`update order_lines set buyer_user_id = $1 where buyer_user_id = $2 or buyer_user_id is null`, [otherBuyer, buyer]);
  const assigned = await pool.query(`update order_lines set buyer_user_id = $1
    where id = (select min(id) from order_lines) or id = (select max(id) from order_lines)`, [buyer]);
  assert.equal(assigned.rowCount, 2);
  await pool.query('update exceptions set opened_by = $1 where order_line_id in ($2, $3)', [otherBuyer, buyer + '-1', buyer + '-2']);
  await pool.query(`update follow_ups set created_at = '2099-01-09', reminder = '{"nextAt":"2099-01-09T01:00:00.000Z"}'
    where id = 'follow-' || (select min(id) from order_lines);
    update settings set delivery_note_alert_days = 2 where id = 'default';
    update delivery_notes set voided_at = now() where batch_id = (select max(id) from order_lines)`);
  await pool.query('vacuum analyze order_lines');
  const sample = await measure('today-badge-sparse', async () => {
    const badge = TodayBadgeSchema.parse(JSON.parse(await read('/api/v1/today/badge')));
    assert.deepEqual(badge, { scope: 'mine', urgent: ownOrders });
  });
  assert.equal(sample.seq_rows, 0, 'sparse badge scanned unrelated orders');
  assert.ok(sample.rows <= ownOrders + 15, 'sparse badge loaded details for cross-buyer exceptions');
}

async function checkSettledBatches(read: Read, { pool, measure, largeOrders }: MovementLoad) {
  const movements = largeOrders - 1;
  await pool.query(`
    update shipments set fulfillment = '{"kind":"verified","unit":"件","reviewReason":null,"evidence":"合成发货凭据"}';
    update receipts set fulfillment = '{"kind":"received","unit":"件","reviewReason":null,"evidence":"合成收货凭据","disposition":"normal"}'`);
  await pool.query('vacuum analyze shipments');
  await pool.query('vacuum analyze receipts');
  await checkInbox(read, { measure, unassigned: 1, label: 'inbox-settled', movementRows: 2 * movements });

  const received = await pool.query("update delivery_batches set status = 'received' where id in (select batch_id from receipts)");
  assert.equal(received.rowCount, movements);
  await pool.query('vacuum analyze delivery_batches');
  await checkInbox(read, { measure, unassigned: largeOrders, label: 'inbox-missing-notes', movementRows: 2 * movements });
  await checkBadge(read, { measure, label: 'today-badge-missing-notes' });
  const notes = await pool.query(`
    insert into delivery_notes (id, created_at, updated_at, batch_id, status, returned_on, created_by)
    select id, now(), now(), batch_id, 'returned', '2099-01-03', created_by from receipts`);
  assert.equal(notes.rowCount, movements);
  await pool.query('vacuum analyze delivery_notes');
  await checkInbox(read, { measure, unassigned: 1, label: 'inbox-received', movementRows: 2 * movements });
  await checkBadge(read, { measure, label: 'today-badge-received' });
}

async function checkSplitBatches(read: Read, { pool, measure, largeOrders }: MovementLoad) {
  const movements = largeOrders - 1;
  const legacy = await pool.query(`
    insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by)
    select 'extra-' || id, now(), now(), batch_id, 40, '2099-01-03', category, source, created_by from receipts`);
  assert.equal(legacy.rowCount, movements);
  await pool.query('vacuum analyze receipts');
  await checkInbox(read, { measure, unassigned: largeOrders, label: 'inbox-mixed-history', movementRows: 3 * movements });

  await pool.query(`
    update receipts set qty = 60 where fulfillment is not null;
    update receipts set fulfillment = '{"kind":"received","unit":"件","reviewReason":null,"evidence":"合成补收凭据","disposition":"normal"}'
      where fulfillment is null;
    update shipments set qty = 35`);
  const split = await pool.query(`
    insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
    select 'extra-' || id, now(), now(), batch_id, 65, '2099-01-02', source, created_by, fulfillment from shipments`);
  assert.equal(split.rowCount, movements);
  await pool.query('vacuum analyze shipments');
  await pool.query('vacuum analyze receipts');
  await checkInbox(read, { measure, unassigned: 1, label: 'inbox-split', movementRows: 4 * movements });
}

async function addOwnerMovements(pool: MovementLoad['pool']) {
  const { buyer, ownOrders } = todayFixture;
  const movementsPerBatch = 100;
  const historySize = ownOrders * movementsPerBatch;
  const shipped = await pool.query(`
    insert into shipments (id, created_at, updated_at, batch_id, qty, shipped_on, source, created_by, fulfillment)
    select b.id || '-own-ship-' || n, now(), now(), b.id, 1, date '2099-01-03' + n % 5, 'manual', $1,
      jsonb_build_object('kind', 'verified', 'unit', '件', 'reviewReason', null, 'evidence', '出库签收 ' || n)
    from delivery_batches b inner join order_lines l on b.order_line_id = l.id
    cross join generate_series(1, $2::int) n where l.buyer_user_id = $1`, [buyer, movementsPerBatch]);
  assert.equal(shipped.rowCount, historySize);
  const received = await pool.query(`
    insert into receipts (id, created_at, updated_at, batch_id, qty, received_on, category, source, created_by, fulfillment)
    select b.id || '-own-receipt-' || n, now(), now(), b.id, 1, date '2099-01-04' + n % 5, 'normal', 'manual', $1,
      jsonb_build_object('kind', 'received', 'unit', '件', 'reviewReason', null, 'evidence', '仓库签收 ' || n, 'disposition', 'normal')
    from delivery_batches b inner join order_lines l on b.order_line_id = l.id
    cross join generate_series(1, $2::int) n where l.buyer_user_id = $1`, [buyer, movementsPerBatch]);
  assert.equal(received.rowCount, historySize);
  await pool.query('vacuum analyze order_lines');
  await pool.query('vacuum analyze shipments');
  await pool.query('vacuum analyze receipts');
}

async function checkOwnerMovements(read: Read, { pool, measure }: MovementLoad) {
  await addOwnerMovements(pool);
  const { buyer, ownOrders } = todayFixture;
  const label = 'inbox-owner-movements';
  const sample = await measure(label, async () => {
    const { paging, counts, items, arrivalMemos } = TodayPageResponseSchema.parse(JSON.parse(await read(inboxUrl)));
    assert.deepEqual(paging.inboxCounts, { today: ownOrders, scheduled: ownOrders / 2, unassigned: 1 });
    assert.equal(paging.total, ownOrders);
    assert.equal(counts.unshipped, 0);
    assert.equal(arrivalMemos.length, 0);
    assert.equal(items.length, 10);
    for (const { ownerUserId, batch } of items) {
      assert.equal(ownerUserId, buyer);
      assert.ok(batch?.fulfillment);
      assert.equal(batch.shippedQty, 100);
      assert.equal(batch.receivedQty, 100);
      assert.equal(batch.lastShippedOn, '2099-01-07');
      assert.equal(batch.fulfillment.verifiedShippedQty, 100);
      assert.equal(batch.fulfillment.verifiedReceivedQty, 100);
      assert.equal(batch.fulfillment.reviewCount, 0);
    }
  });
  assert.ok(sample.rows <= 6 * ownOrders + 30, label + ': too many rows returned');
  assert.ok(sample.calls <= 12, label + ': too many SQL calls');
  assert.equal(sample.temp_blocks, 0, label + ': fulfillment summary spilled to disk');
}

export function responseDigest(body: string) {
  return createHash('sha256').update(body).digest('hex');
}

export async function runLoad({ read, expected, sample }: Workload & { readonly sample?: (url: string, ms: number) => void }) {
  const latency: number[] = [];
  const started = performance.now();
  let next = 0;
  async function worker() {
    while (next < requests) {
      const index = next++ % urls.length;
      const url = urls[index];
      assert.ok(url);
      const start = performance.now();
      const body = await read(url);
      const ms = performance.now() - start;
      latency.push(ms);
      assert.equal(body === expected[index], true, url);
      sample?.(url, ms);
    }
  }
  const results = await Promise.allSettled(Array.from({ length: workers }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.equal(latency.length, requests);
  const rps = Math.round(requests * 1000 / (performance.now() - started));
  return { workers, requests, rps, ...latencyPercentiles(latency) };
}

export function latencyPercentiles(samples: readonly number[]) {
  assert.ok(samples.length > 0);
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(sorted[Math.ceil(p * sorted.length) - 1] ?? 0);
  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

export async function load({ read, expected, pool }: Workload & {
  readonly pool: { readonly waitingCount: number };
}) {
  let peakRss = 0;
  let peakHeap = 0;
  let waiting = 0;
  const stats = await runLoad({ read, expected, sample: () => {
    const memory = process.memoryUsage();
    peakRss = Math.max(peakRss, memory.rss);
    peakHeap = Math.max(peakHeap, memory.heapUsed);
    waiting = Math.max(waiting, pool.waitingCount);
  } });
  console.log(JSON.stringify({ ...stats, peakRss, peakHeap, waiting, responses: expected.map(responseDigest) }));
}
