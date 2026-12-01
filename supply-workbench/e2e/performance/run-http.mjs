import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';
import { createScenarios } from './request-scenarios.mjs';

const { values: options } = parseArgs({ options: {
  origin: { type: 'string' }, iterations: { type: 'string', default: '30' },
  warmup: { type: 'string', default: '5' }, out: { type: 'string' },
  user: { type: 'string', default: '0199f0a0-0000-7000-8000-000000000002' },
  scenarios: { type: 'string' }, 'delivery-workspace': { type: 'boolean', default: false },
} });
const deliveryWorkspace = options['delivery-workspace'];
const scenarios = createScenarios(deliveryWorkspace);
const origin = new URL(options.origin ?? '');
assert.equal(origin.protocol, 'http:');
assert.equal(origin.hostname, '127.0.0.1');
assert.equal(origin.href, origin.origin + '/');
assert.ok(origin.port && origin.port !== '8080', 'Use a dedicated loopback port for performance measurements');
const iterations = Number(options.iterations);
const warmup = Number(options.warmup);
assert.ok(Number.isSafeInteger(iterations) && iterations >= 1);
assert.ok(Number.isSafeInteger(warmup) && warmup >= 0);
const selected = options.scenarios === undefined ? Object.keys(scenarios) : options.scenarios.split(',');
for (const name of selected) assert.ok(Object.hasOwn(scenarios, name), 'Unknown scenario ' + name);
assert.ok(process.env.DEV_ACCESS_CODE, 'Set the isolated server DEV_ACCESS_CODE');
const headers = { accept: 'application/json' };
const accessCode = process.env.DEV_ACCESS_CODE;
const rows = [];
const errors = [];

const login = await fetchApi('/api/v1/auth/dev/login', { userId: options.user, accessCode });
assert.equal(login.response.status, 200, 'Dev login should return 200');
assert.equal(JSON.parse(login.text).id, options.user);
const cookie = login.response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
assert.notEqual(cookie, '');
headers.cookie = cookie;
const me = await fetchApi('/api/v1/me');
assert.equal(me.response.status, 200);
assert.equal(JSON.parse(me.text).id, options.user);
assert.ok(timingOf(me.response).queryCount >= 1, 'The session must run through the database');

for (let round = -warmup; round < iterations; round += 1) {
  for (const scenario of selected) {
    try {
      await scenarios[scenario]((step, path, validate, config) => read({ round, scenario, step, path, validate, config }));
    } catch (error) {
      errors.push({ round, scenario, error: String(error) });
    }
  }
}
const summary = summarize(rows);
const report = { origin: origin.origin, user: options.user, warmup, iterations, deliveryWorkspace, scenarios: selected, errors, summary, rows };
const json = JSON.stringify(report, null, 2) + '\n';
if (options.out === undefined) process.stdout.write(json);
else {
  await writeFile(options.out, json, { flag: 'wx' });
  process.stdout.write(JSON.stringify({ file: options.out, samples: rows.length, errors, summary }, null, 2) + '\n');
}
process.exitCode = errors.length === 0 ? 0 : 1;

async function read({ round, scenario, step, path, validate, config = {} }) {
  const row = { round, scenario, step, method: config.body === undefined ? 'GET' : 'POST', path };
  rows.push(row);
  const { response, text, httpMs } = await fetchApi(path, config.body);
  Object.assign(row, { status: response.status, httpMs, bytes: Buffer.byteLength(text) });
  assert.equal(response.status, 200, path);
  Object.assign(row, timingOf(response));
  assert.ok(row.queryCount > 0 && row.pgMs > 0, path + ' ran no measured PostgreSQL work');
  assert.equal(row.failedQueries, 0, path + ' ran failing PostgreSQL work');
  assert.equal(row.pendingQueries, 0, path + ' returned while PostgreSQL was still in flight');
  const body = validate(JSON.parse(text));
  row.observed = config.observe === undefined ? body : config.observe(body);
  row.ok = true;
  return body;
}

async function fetchApi(path, body) {
  const url = new URL(path, origin);
  const request = body === undefined
    ? { headers }
    : { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) };
  const started = performance.now();
  const response = await globalThis.fetch(url, { ...request, redirect: 'error', signal: globalThis.AbortSignal.timeout(120_000) });
  const bytes = await response.arrayBuffer();
  const httpMs = performance.now() - started;
  return { response, text: Buffer.from(bytes).toString('utf8'), httpMs };
}

function timingOf(response) {
  const requestId = response.headers.get('x-perf-request-id');
  const serverTiming = response.headers.get('server-timing');
  assert.ok(requestId && serverTiming, 'Expected the performance preload Server-Timing headers');
  const metrics = Object.fromEntries(serverTiming.split(', ').map((entry) => {
    const [name, parameter] = entry.split(';');
    return [name, Number(parameter.replace(/^(?:dur=|desc=")|"$/gu, ''))];
  }));
  const { pg: pgMs, 'pg-pool': poolMs, 'pg-count': queryCount, 'pg-rows': returnedRows,
    'pg-failed': failedQueries, 'pg-pending': pendingQueries } = metrics;
  for (const value of [pgMs, poolMs, queryCount, returnedRows, failedQueries, pendingQueries]) assert.ok(Number.isFinite(value));
  return { requestId, pgMs, poolMs, queryCount, returnedRows, failedQueries, pendingQueries };
}

function summarize(samples) {
  const byStep = Map.groupBy(samples.filter((row) => row.round >= 0), (row) => row.scenario + '/' + row.step);
  return Object.fromEntries(Array.from(byStep, ([step, all]) => {
    const passed = all.filter((row) => row.ok);
    return [step, {
      count: passed.length, errors: all.length - passed.length,
      httpMs: distribution(passed, 'httpMs'), pgMs: distribution(passed, 'pgMs'), poolMs: distribution(passed, 'poolMs'),
      queryCount: distribution(passed, 'queryCount'), returnedRows: distribution(passed, 'returnedRows'),
      bytes: distribution(passed, 'bytes'),
    }];
  }));
}

function distribution(samples, field) {
  if (samples.length === 0) return null;
  const sorted = samples.map((row) => row[field]).toSorted((a, b) => a - b);
  const percentile = (p) => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(3));
  return { min: sorted[0], p50: percentile(0.50), p95: percentile(0.95), max: sorted.at(-1) };
}
