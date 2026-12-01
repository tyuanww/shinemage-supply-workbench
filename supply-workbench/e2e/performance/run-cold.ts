import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { access, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { clearTimeout, setTimeout } from 'node:timers';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { ProductOverviewSchema } from '../../packages/contracts/dist/index.js';
import { postgres, syntheticDatabase } from './local-postgres.ts';

const { values: { app, out, 'web-dir': webDir } } = parseArgs({
  options: { app: { type: 'string' }, out: { type: 'string' }, 'web-dir': { type: 'string' } },
});
assert.ok(app && out, 'Provide --app (built supply-workbench directory) and --out');
const database = syntheticDatabase();
const { PORT, DEV_ACCESS_CODE, SESSION_SECRET, UPLOAD_DIR, PERF_REQUEST_TRACE } = process.env;
const port = Number(PORT);
assert.ok(Number.isInteger(port) && port >= 1024 && port < 65_536 && port !== 8080, 'Set a dedicated PORT');
assert.ok(DEV_ACCESS_CODE && SESSION_SECRET && UPLOAD_DIR && PERF_REQUEST_TRACE, 'Set isolated dev credentials, upload directory, and a new request trace path');
assert.ok(!(await listening()), 'The isolated PORT already has a listener');

const cwd = resolve(app);
const serveWebDir = webDir === undefined ? resolve(cwd, 'apps/web/dist/app') : resolve(webDir);
await access(resolve(serveWebDir, 'index.html'));
const preload = new URL('./instrument-requests.ts', import.meta.url).href;
const start = performance.now();
const child = spawn(process.execPath, ['--experimental-strip-types', '--import', preload,
  '--import', './docker/register.mts', 'docker/start.ts'], {
  cwd,
  env: {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    DATABASE_URL: database.href,
    TZ_BUSINESS: 'Asia/Shanghai',
    AUTH_MODE: 'dev',
    ALLOW_DEV_LOGIN: 'enabled',
    PORT, DEV_ACCESS_CODE, SESSION_SECRET, UPLOAD_DIR, PERF_REQUEST_TRACE,
    SERVE_WEB_DIR: serveWebDir,
  },
  stdio: ['ignore', 'inherit', 'inherit'],
});
const closed = once(child, 'close').catch(() => []);
let spawnError: Error | undefined;
child.on('error', error => { spawnError = error; });
const admin = '0199f0a0-0000-7000-8000-000000000001';
const product = 'ui-demo-cleanser-channel';
const productPath = '/api/v1/products/' + product + '?owners=1';
try {
  while (!(await listening())) {
    if (spawnError) throw spawnError;
    assert.equal(child.exitCode, null, 'App exited before it began listening');
    assert.ok(performance.now() - start < 30_000, 'App did not begin listening');
    await delay(10);
  }
  const startupMs = performance.now() - start;
  const login = await request('/api/v1/auth/dev/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: admin, accessCode: DEV_ACCESS_CODE }),
  });
  assert.equal(login.body.id, admin);
  const cookie = login.response.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.ok(cookie);
  const first = await productRequest(cookie);
  const repeat = await productRequest(cookie);
  assert.deepEqual(first.observed, repeat.observed);

  // The metadata query comes after both timed reads.
  const client = new (postgres().Client)({ connectionString: database.href, connectionTimeoutMillis: 5_000 });
  await client.connect();
  let pg;
  try {
    const { rows: [row] } = await client.query(`SELECT pg_postmaster_start_time() AS started,
      clock_timestamp() AS observed, current_setting('shared_buffers') AS buffers,
      current_setting('server_version') AS version`);
    assert.match(row.version, /^16\./u, 'Expected PostgreSQL 16');
    pg = { version: row.version, sharedBuffers: row.buffers, startedAt: row.started.toISOString(),
      observedAt: row.observed.toISOString(), uptimeAtAppSpawnMs: performance.timeOrigin + start - row.started.valueOf() };
  } finally {
    await client.end();
  }
  const report = { startupMs, startupAt: new Date(performance.timeOrigin + start).toISOString(),
    postgres: pg, login: login.timing, first, repeat };
  await writeFile(out, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
} finally {
  child.kill('SIGTERM');
  const forcedStop = setTimeout(() => child.kill('SIGKILL'), 8_000);
  try {
    await closed;
  } finally {
    clearTimeout(forcedStop);
  }
}

function listening(): Promise<boolean> {
  return new Promise<boolean>(done => {
    const socket = connect(port, '127.0.0.1');
    socket.setTimeout(1_000);
    socket.once('connect', () => { socket.destroy(); done(true); });
    socket.once('error', () => { socket.destroy(); done(false); });
    socket.once('timeout', () => { socket.destroy(); done(false); });
  });
}

async function request(path: string, options: Parameters<typeof globalThis.fetch>[1]) {
  const began = performance.now();
  const response = await globalThis.fetch('http://127.0.0.1:' + port + path,
    { ...options, redirect: 'error', signal: globalThis.AbortSignal.timeout(30_000) });
  const raw = await response.arrayBuffer();
  const ms = performance.now() - began;
  assert.equal(response.status, 200, path);
  const requestId = response.headers.get('x-perf-request-id');
  const serverTiming = response.headers.get('server-timing');
  assert.ok(requestId && serverTiming, path + ' is missing request instrumentation');
  assert.match(serverTiming, /\bpg-count;desc="[1-9]\d*"/u);
  assert.match(serverTiming, /\bpg-failed;desc="0"/u);
  assert.match(serverTiming, /\bpg-pending;desc="0"/u);
  return { response, body: JSON.parse(Buffer.from(raw).toString('utf8')),
    timing: { path, status: response.status, ms, bytes: raw.byteLength, requestId, serverTiming } };
}

async function productRequest(cookie: string) {
  const { timing, body } = await request(productPath, { headers: { cookie } });
  const overview = ProductOverviewSchema.parse(body);
  assert.equal(overview.product.id, product);
  const { byStage, total } = overview.cards.purchases;
  const stageTotal = Object.values(byStage).reduce((sum, count) => sum + count, 0);
  assert.equal(stageTotal, 5);
  assert.equal(total, stageTotal);
  return { ...timing, observed: { product, stageTotal, purchaseTotal: total } };
}
