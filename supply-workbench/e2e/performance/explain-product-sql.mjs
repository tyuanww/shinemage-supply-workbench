import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { postgres, syntheticDatabase } from './local-postgres.mjs';

const { values: { trace, out } } = parseArgs({ options: { trace: { type: 'string' }, out: { type: 'string' } } });
assert.ok(trace && out, 'Provide --trace and --out');
const database = syntheticDatabase();
const content = await readFile(trace, 'utf8');
const unique = new Map();
for (const line of content.trim().split('\n').filter(Boolean)) {
  const sample = JSON.parse(line);
  assert.match(sample.path, /^\/api\/v1\/products(?:[/?]|$)/u);
  assert.match(sample.text, /^\s*(?:select|with)\b/iu);
  assert.ok(Array.isArray(sample.values));
  const key = JSON.stringify([sample.path, sample.text, sample.values]);
  if (!unique.has(key)) unique.set(key, { ...sample, occurrences: 0 });
  unique.get(key).occurrences += 1;
}
assert.ok(unique.size > 0, 'The SQL trace has no sampled product queries');

const pg = postgres();
const client = new pg.Client({ connectionString: database.href });
const plans = [];
await client.connect();
try {
  await client.query('BEGIN READ ONLY');
  await client.query("SET LOCAL statement_timeout = '30s'");
  for (const sample of unique.values()) {
    const result = await client.query({
      text: 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' + sample.text,
      values: sample.values,
      queryMode: 'extended',
    });
    plans.push({ ...sample, plan: result.rows[0]['QUERY PLAN'][0] });
  }
  await client.query('ROLLBACK');
} finally {
  await client.end();
}
const evidence = { database: database.pathname.slice(1), samples: unique.size, plans };
await writeFile(out, JSON.stringify(evidence, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
process.stdout.write(JSON.stringify({ file: out, queries: unique.size }) + '\n');
