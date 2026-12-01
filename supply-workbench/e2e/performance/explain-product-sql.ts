import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { postgres, syntheticDatabase, type ProductSqlSample } from './local-postgres.ts';

type ReplayedSample = ProductSqlSample & { occurrences: number };
type ExplainResult = { 'QUERY PLAN': readonly unknown[] };

const { values: { trace, out } } = parseArgs({ options: { trace: { type: 'string' }, out: { type: 'string' } } });
assert.ok(trace && out, 'Provide --trace and --out');
const database = syntheticDatabase();
const content = await readFile(trace, 'utf8');
const unique = new Map<string, ReplayedSample>();
for (const line of content.trim().split('\n').filter(Boolean)) {
  const sample = parseSample(line);
  const key = JSON.stringify([sample.path, sample.text, sample.values]);
  const existing = unique.get(key);
  if (existing === undefined) unique.set(key, { ...sample, occurrences: 1 });
  else existing.occurrences += 1;
}
assert.ok(unique.size > 0, 'The SQL trace has no sampled product queries');

const pg = postgres();
const client = new pg.Client({ connectionString: database.href });
const plans: (ReplayedSample & { readonly plan: unknown })[] = [];
await client.connect();
try {
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '30s'");
  for (const sample of unique.values()) {
    const statement = {
      text: 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sample.text,
      values: sample.values,
      queryMode: 'extended',
    };
    const result = await client.query<ExplainResult>(statement);
    const row = result.rows[0];
    assert.ok(row !== undefined);
    plans.push({ ...sample, plan: row['QUERY PLAN'][0] });
  }
  await client.query('ROLLBACK');
} finally {
  await client.end();
}
const evidence = { database: database.pathname.slice(1), samples: unique.size, plans };
await writeFile(out, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
process.stdout.write(JSON.stringify({ file: out, queries: unique.size }) + '\n');

function parseSample(line: string): ProductSqlSample {
  const body: unknown = JSON.parse(line);
  assert.ok(typeof body === 'object' && body !== null);
  assert.ok('id' in body && typeof body.id === 'string');
  assert.ok('path' in body && typeof body.path === 'string');
  assert.ok('text' in body && typeof body.text === 'string');
  assert.ok('values' in body && Array.isArray(body.values));
  assert.ok('returnedRows' in body && typeof body.returnedRows === 'number');
  assert.match(body.path, /^\/api\/v1\/products(?:[/?]|$)/u);
  assert.match(body.text, /^\s*(?:select|with)\b/iu);
  return { id: body.id, path: body.path, text: body.text, values: body.values, returnedRows: body.returnedRows };
}
