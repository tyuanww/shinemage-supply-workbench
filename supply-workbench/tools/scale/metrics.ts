import assert from 'node:assert/strict';
import type { AppHandle } from '../../packages/persistence/src/index.js';

type Pool = Extract<AppHandle['db']['$client'], { connect: unknown }>;
type Statements = {
  calls: number;
  movement_calls: number;
  rows: number;
  exec_ms: number;
  shared_blocks: number;
  temp_blocks: number;
  wal_bytes: number;
};

type Counters = {
  order_line_index_entries: number;
  seq_rows: number;
  follow_up_seq_rows: number;
  movement_seq_rows: number;
  version_checks: number;
  version_batches: number;
  snapshots: number;
};

async function counters(pool: Pool) {
  await Promise.all(Array.from({ length: pool.totalCount }, async () => {
    const client = await pool.connect();
    try {
      await client.query('select pg_stat_force_next_flush()');
    } finally {
      client.release();
    }
  }));
  const result = await pool.query<Counters>(`
    select (select sum(idx_tup_read)::int from pg_stat_user_indexes
      where schemaname = 'public' and relname = 'order_lines') as order_line_index_entries,
      (select sum(seq_tup_read)::int from pg_stat_user_tables
      where schemaname = 'public' and relname in ('order_lines', 'purchase_orders', 'delivery_batches', 'follow_ups', 'exceptions')) as seq_rows,
      (select seq_tup_read::int from pg_stat_user_tables where schemaname = 'public' and relname = 'follow_ups') as follow_up_seq_rows,
      (select sum(seq_tup_read)::int from pg_stat_user_tables
      where schemaname = 'public' and relname in ('shipments', 'receipts')) as movement_seq_rows,
      coalesce(sum(calls) filter (where funcname = 'record_product_archive_version'), 0)::int as version_checks,
      coalesce(sum(calls) filter (where funcname = 'record_product_archive_versions'), 0)::int as version_batches,
      coalesce(sum(calls) filter (where funcname = 'product_archive_snapshot'), 0)::int as snapshots
    from pg_stat_user_functions where schemaname = 'public'`);
  const row = result.rows[0];
  assert.ok(row);
  return row;
}

async function statements(pool: Pool) {
  const result = await pool.query<Statements>(`
    select (sum(calls) filter (where query !~* '^select record_product_archive_version'))::int as calls,
      coalesce(sum(calls) filter (where query ~* '\\m(shipments|receipts)\\M'), 0)::int as movement_calls,
      sum(rows)::int as rows, round(sum(total_exec_time))::int as exec_ms,
      sum(shared_blks_hit + shared_blks_read)::int as shared_blocks, sum(temp_blks_written)::int as temp_blocks,
      sum(wal_bytes)::float8 as wal_bytes
    from pg_stat_statements where dbid = (select oid from pg_database where datname = current_database())
      and query !~* '^select pg_stat_statements_reset' and toplevel`);
  const stats = result.rows[0];
  assert.ok(stats && stats.calls > 0 && stats.rows > 0);
  return stats;
}

export function measurePostgres(pool: Pool) {
  return async (label: string, work: () => Promise<void>) => {
    const before = await counters(pool);
    await pool.query('select pg_stat_statements_reset()');
    const start = performance.now();
    await work();
    const ms = Math.round(performance.now() - start);
    const sql = await statements(pool);
    const after = await counters(pool);
    const stats = {
      label, ms, ...sql,
      order_line_index_entries: after.order_line_index_entries - before.order_line_index_entries,
      seq_rows: after.seq_rows - before.seq_rows,
      movement_seq_rows: after.movement_seq_rows - before.movement_seq_rows,
      follow_up_seq_rows: after.follow_up_seq_rows - before.follow_up_seq_rows,
      version_checks: after.version_checks - before.version_checks,
      version_batches: after.version_batches - before.version_batches,
      snapshots: after.snapshots - before.snapshots,
    };
    console.log(JSON.stringify(stats));
    return stats;
  };
}
