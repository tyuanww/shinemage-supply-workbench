import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, loadavg } from 'node:os';
import type { BrowserContext } from '../../node_modules/.pnpm/node_modules/playwright/index.js';
import { browserActions, deliveryJourney, productJourney, riskJourney } from './browser-journeys.ts';
import { intervalUnion, measurePage, type Interval, type Sample } from './browser-measure.ts';

const users = {
  admin: '0199f0a0-0000-7000-8000-000000000001',
  buyer: '0199f0a0-0000-7000-8000-000000000002',
};
const journeys = [
  { name: 'risk', role: 'buyer', visit: riskJourney },
  { name: 'delivery', role: 'buyer', visit: deliveryJourney },
  { name: 'products', role: 'admin', visit: productJourney },
] as const;
const devices = [
  { name: 'desktop', useTouch: false, viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
  { name: 'mobile', useTouch: true, viewport: { width: 390, height: 844 }, deviceScaleFactor: 3 },
] as const;
type Device = typeof devices[number];
type Journey = typeof journeys[number];
type Pass = 'fresh' | 'repeat';
type RecordedSample = Sample & {
  readonly device: Device['name'];
  readonly role: Journey['role'];
  readonly journey: Journey['name'];
  readonly trial: number;
  readonly pass: Pass;
};

const origin = new URL(process.env.PERF_BROWSER_ORIGIN ?? '');
assert.ok(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' && origin.pathname === '/' && origin.port && origin.port !== '8080',
  'PERF_BROWSER_ORIGIN 需指向独立的 127.0.0.1 端口');
const accessCode = process.env.DEV_ACCESS_CODE;
assert.ok(accessCode, '缺隔离库 DEV_ACCESS_CODE');
const trialCount = Number(process.env.PERF_BROWSER_TRIALS ?? '5');
assert.ok(Number.isSafeInteger(trialCount) && trialCount > 0, 'PERF_BROWSER_TRIALS 需为正整数');
const fixtureDay = process.env.PERF_FIXTURE_DAY ?? process.env.PERF_BROWSER_FIXTURE_DAY ?? new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
assert.match(fixtureDay, /^\d{4}-\d{2}-\d{2}$/u, 'PERF_FIXTURE_DAY 需为上海时区种数日期');
assert.ok(Number.isFinite(Date.parse(fixtureDay)), 'PERF_FIXTURE_DAY 需为有效日期');
const journeyNames = selections('PERF_BROWSER_JOURNEYS', journeys.map(({ name }) => name));
const deviceNames = selections('PERF_BROWSER_DEVICES', devices.map(({ name }) => name));
const passes = selections('PERF_BROWSER_PASSES', ['fresh', 'repeat']);
const tracePath = process.env.PERF_REQUEST_TRACE;
const shouldRequireTiming = process.env.PERF_BROWSER_REQUIRE_TIMING !== '0';

const requireWeb = createRequire(new URL('../../packages/report-renderers/package.json', import.meta.url));
const { chromium }: typeof import('../../node_modules/.pnpm/node_modules/playwright/index.js') = requireWeb('playwright');
const channel = process.env.PERF_BROWSER_CHANNEL ?? 'chrome';
const loadAtStart = loadavg();
const browser = await chromium.launch({ headless: true, channel });
const browserVersion = browser.version();
const samples: RecordedSample[] = [];
const failedJourneys: {
  readonly device: Device['name'];
  readonly journey: Journey['name'];
  readonly trial: number;
  readonly pass: Pass | 'login' | 'prime';
  readonly location: string | null;
  readonly error: string;
}[] = [];
try {
  for (let trial = 1; trial <= trialCount; trial++) {
    for (const device of devices.filter(({ name }) => deviceNames.includes(name))) {
      for (const journey of journeys.filter(({ name }) => journeyNames.includes(name))) await visit({ device, journey, trial });
    }
  }
} finally {
  await browser.close();
}

const traces = tracePath === undefined ? null : await readTrace(tracePath);
const reported = samples.map(sample => mergeTrace(sample, traces));
const result = {
  origin: origin.origin,
  webAsset: await runtimeWebAsset(),
  label: process.env.PERF_BROWSER_LABEL ?? null,
  runtimeCommit: process.env.PERF_BROWSER_SERVER_SHA ?? null,
  environment: { platform: process.platform, arch: process.arch, browserVersion, channel,
    cores: cpus().length, loadAtStart, loadAtEnd: loadavg(), mobileEmulated: true, networkThrottled: false },
  settings: { trials: trialCount, fixtureDay, devices: devices.filter(({ name }) => deviceNames.includes(name)),
    journeys: journeyNames, passes, expectedActions: browserActions, requireServerTiming: shouldRequireTiming, joinedServerTrace: traces !== null,
    fresh: 'New Chromium context for each journey. Sign-in and the source screen are already ready.',
    repeat: 'Second traversal in the same context. The source screen is reopened.',
    readiness: 'Browser click/tap or change to a business-specific DOM milestone confirmed in consecutive paint frames.',
    requestWindow: 'Same-origin API and file calls started with the action, until initial calls finish and 160 ms pass without a new call.' },
  failedJourneys,
  businessDays: [...new Set(samples.flatMap(({ businessDate }) => businessDate === null ? [] : [businessDate]))].sort(),
  summary: summarize(reported),
  samples: reported,
};
const output = JSON.stringify(result, null, 2) + '\n';
const path = process.env.PERF_BROWSER_OUT;
if (path === undefined) console.log(output);
else await writeFile(path, output);
if (failedJourneys.length > 0 || reported.some(({ errors }) => errors.length > 0)) process.exitCode = 1;

async function runtimeWebAsset() {
  const response = await fetch(new URL('/today', origin));
  assert.equal(response.status, 200, '读取实际工作台首页文档');
  const entry = (await response.text()).match(/\bsrc="(\/assets\/index-[\w-]+\.js)"/u)?.[1];
  assert.ok(entry, '实际工作台文档应提供构建后的入口脚本');
  const asset = await fetch(new URL(entry, origin));
  assert.equal(asset.status, 200, '读取工作台实际入口脚本');
  const sha256 = createHash('sha256').update(Buffer.from(await asset.arrayBuffer())).digest('hex');
  return { entry, sha256 };
}

function selections(variable: string, allowed: readonly string[]) {
  const requested = process.env[variable]?.split(',') ?? allowed;
  assert.ok(requested.every(item => allowed.includes(item)), variable + ' 选项为 ' + allowed.join(','));
  return requested;
}

async function visit({ device, journey, trial }: { readonly device: Device; readonly journey: Journey; readonly trial: number }) {
  const context = await browser.newContext({
    viewport: device.viewport, deviceScaleFactor: device.deviceScaleFactor, isMobile: device.useTouch, hasTouch: device.useTouch,
  });
  const log = (pass: Pass | 'login' | 'prime', location: string | null, error: unknown) => {
    const failure = { device: device.name, journey: journey.name, trial, pass, location, error: String(error) };
    failedJourneys.push(failure);
    console.error(JSON.stringify(failure));
  };
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8_000);
    try {
      await login(context, journey.role);
    } catch (error: unknown) {
      log('login', null, error);
      return;
    }
    const measurement = measurePage({ page, origin, useTouch: device.useTouch });
    try {
      for (const pass of ['fresh', 'repeat'] as const) {
        const isMeasured = passes.includes(pass);
        if (!isMeasured && (pass === 'repeat' || !passes.includes('repeat'))) continue;
        try {
          const remainingActions = new Set(browserActions[journey.name]);
          await journey.visit({ page, origin, fixtureDay, useTouch: device.useTouch, run: async action => {
            assert.ok(remainingActions.delete(action.name), '意外或重复测量 ' + action.name);
            const sample = await measurement.run(action);
            if (isMeasured) samples.push({ ...sample, device: device.name, role: journey.role, journey: journey.name, trial, pass });
            if (sample.errors.length > 0) throw new Error(action.name + ': ' + sample.errors.join('; '));
          } });
          assert.equal(remainingActions.size, 0, '缺少测量 ' + [...remainingActions].join(', '));
        } catch (error: unknown) {
          log(isMeasured ? pass : 'prime', page.url(), error);
          break;
        }
      }
    } finally {
      measurement.stop();
    }
  } finally {
    await context.close();
  }
}

async function login(context: BrowserContext, role: Journey['role']) {
  const response = await context.request.post(new URL('/api/v1/auth/dev/login', origin).href,
    { data: { userId: users[role], accessCode } });
  assert.equal(response.status(), 200, '合成账号登录');
  const current = await context.request.get(new URL('/api/v1/me', origin).href);
  assert.equal(current.status(), 200, '读取已登录账号');
  const actor: unknown = await current.json();
  assert.ok(actor !== null && typeof actor === 'object' && 'id' in actor && 'roles' in actor && Array.isArray(actor.roles));
  assert.equal(actor.id, users[role]);
  assert.ok(actor.roles.includes(role), '角色与测量操作一致');
  if (role === 'buyer') assert.ok(!actor.roles.includes('admin'), '采购账号没有管理员角色');
}

type Trace = {
  readonly id: string;
  readonly path: string;
  readonly method: string;
  readonly status: number;
  readonly timeOriginUnixMs: number;
  readonly requestStarted: number;
  readonly queryCount: number;
  readonly returnedRows: number;
  readonly failedQueries: number;
  readonly pendingQueries: number;
  readonly pgIntervals: readonly Interval[];
  readonly poolIntervals: readonly Interval[];
};

function isInterval(value: unknown): value is Interval {
  return Array.isArray(value) && value.length === 2 && Number.isFinite(value[0]) && Number.isFinite(value[1]) && value[0] <= value[1];
}

function isTrace(value: unknown): value is Trace {
  return value !== null && typeof value === 'object' &&
    'id' in value && typeof value.id === 'string' && 'path' in value && typeof value.path === 'string' &&
    'method' in value && typeof value.method === 'string' && 'status' in value && typeof value.status === 'number' &&
    'timeOriginUnixMs' in value && typeof value.timeOriginUnixMs === 'number' &&
    'requestStarted' in value && typeof value.requestStarted === 'number' &&
    'queryCount' in value && typeof value.queryCount === 'number' &&
    'returnedRows' in value && typeof value.returnedRows === 'number' &&
    'failedQueries' in value && typeof value.failedQueries === 'number' &&
    'pendingQueries' in value && typeof value.pendingQueries === 'number' &&
    'pgIntervals' in value && Array.isArray(value.pgIntervals) && value.pgIntervals.every(isInterval) &&
    'poolIntervals' in value && Array.isArray(value.poolIntervals) && value.poolIntervals.every(isInterval);
}

async function readTrace(path: string) {
  const lines = (await readFile(path, 'utf8')).split('\n');
  lines.pop(); // Ignore an incomplete trailing record while the server still accepts requests.
  return new Map(lines.filter(Boolean).map(line => {
    const parsed: unknown = JSON.parse(line);
    assert.ok(isTrace(parsed), '有不完整的服务端请求记录');
    return [parsed.id, parsed];
  }));
}

function mergeTrace(sample: RecordedSample, traces: ReadonlyMap<string, Trace> | null) {
  const errors = [...sample.errors];
  const matching: Trace[] = [];
  const requests = [...sample.apiRequests, ...sample.files];
  for (const request of requests) {
    if (request.requestId === null || request.pgMs === null || request.pgPoolMs === null || request.queryCount === null
      || request.returnedRows === null || request.failedQueries === null || request.pendingQueries === null) {
      if (shouldRequireTiming) errors.push('请求缺少服务端测量 ' + request.url);
      continue;
    }
    if (traces === null) {
      if (request.failedQueries > 0 || request.pendingQueries > 0) errors.push('数据库查询失败或未完成 ' + request.url);
      continue;
    }
    const trace = traces.get(request.requestId);
    // The two monotonic clocks are only coarsely aligned. Use age to reject a cached response's old ID.
    const isOld = trace !== undefined && request.startedAt >= 0 && trace.timeOriginUnixMs + trace.requestStarted < request.startedAt - 100;
    if (trace === undefined || trace.path !== request.url || trace.method !== request.method || trace.status !== request.status || isOld) {
      errors.push('未能关联服务端请求 ' + request.requestId + ' ' + request.url);
    } else {
      matching.push(trace);
      if (trace.failedQueries > 0 || trace.pendingQueries > 0) errors.push('数据库查询失败或未完成 ' + request.url);
    }
  }
  const spans = (key: 'pgIntervals' | 'poolIntervals') => matching.flatMap(item =>
    item[key].map(([start, end]): Interval => [start + item.timeOriginUnixMs, end + item.timeOriginUnixMs]));
  const isComplete = traces !== null && matching.length === requests.length;
  const queries = spans('pgIntervals');
  const pool = spans('poolIntervals');
  return {
    ...sample,
    errors,
    pgQueryUnionMs: isComplete ? intervalUnion(queries) : null,
    pgPoolUnionMs: isComplete ? intervalUnion(pool) : null,
    pgReadUnionMs: isComplete ? intervalUnion([...queries, ...pool]) : null,
    queryCount: totalIfKnown((isComplete ? matching : requests).map(({ queryCount }) => queryCount)),
    returnedRows: totalIfKnown((isComplete ? matching : requests).map(({ returnedRows }) => returnedRows)),
  };
}

function totalIfKnown(values: (number | null)[]) {
  return values.reduce<number | null>((total, value) => total === null || value === null ? null : total + value, 0);
}

function summarize(samples: ReturnType<typeof mergeTrace>[]) {
  const groups = new Map<string, typeof samples>();
  for (const sample of samples) {
    const key = [sample.action, sample.device, sample.role, sample.pass].join('/');
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [sample]);
    else group.push(sample);
  }
  return [...groups].map(([scenario, measured]) => {
    const passed = measured.filter(({ errors }) => errors.length === 0);
    const clickTimes = stats(passed.map(item => item.clickToReadableMs));
    return { scenario, expected: trialCount, attempts: measured.length, failures: measured.length - passed.length,
      clickTimingMisses: trialCount - (clickTimes?.count ?? 0),
      clickToReadableMs: clickTimes,
      apiHttpUnionMs: stats(passed.map(item => item.apiHttpUnionMs)),
      httpReadUnionMs: stats(passed.map(item => item.httpReadUnionMs)),
      pgReadUnionMs: stats(passed.map(item => item.pgReadUnionMs)),
      pgQueryUnionMs: stats(passed.map(item => item.pgQueryUnionMs)),
      pgPoolUnionMs: stats(passed.map(item => item.pgPoolUnionMs)),
      apiRequests: stats(passed.map(item => item.apiRequests.length)), files: stats(passed.map(item => item.files.length)),
      queryCount: stats(passed.map(item => item.queryCount)), returnedRows: stats(passed.map(item => item.returnedRows)),
    };
  });
}

function stats(values: (number | null)[]) {
  const sorted = values.flatMap(value => value === null ? [] : [value]).sort((a, b) => a - b);
  const min = sorted[0];
  const max = sorted.at(-1);
  const lower = sorted[Math.floor((sorted.length - 1) / 2)];
  const upper = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
  return min === undefined || max === undefined || lower === undefined || upper === undefined || p95 === undefined
    ? null : { count: sorted.length, min, p50: (lower + upper) / 2, p95, max };
}
