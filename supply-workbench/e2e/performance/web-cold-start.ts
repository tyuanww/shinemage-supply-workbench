import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { cpus, loadavg } from 'node:os';
import type { Page } from '../../node_modules/.pnpm/node_modules/playwright/index.js';

const args = process.argv.slice(2);
const output = args.shift();
assert.ok(output && args.length > 0 && args.length % 3 === 0,
  'Usage: web-cold-start.ts <output.json> <label> <sha> <loopback-origin> [<label> <sha> <loopback-origin>]');
const trialCount = Number(process.env.WEB_COLD_TRIALS ?? '5');
assert.ok(Number.isSafeInteger(trialCount) && trialCount > 0);
const accessCode = process.env.DEV_ACCESS_CODE;
assert.ok(accessCode, 'Set DEV_ACCESS_CODE for the isolated application');
const decodedBudget = {
  'signed-out-login': 1_100_000,
  'buyer-default': 1_970_000,
  'manager-default': 1_970_000,
  'admin-default': 1_750_000,
};

const scenarios = [
  { name: 'signed-out-login', userId: undefined, entry: '/login', destination: '/login', ready: 'form button[type=submit]' },
  { name: 'buyer-default', userId: '0199f0a0-0000-7000-8000-000000000002', entry: '/', destination: '/today',
    ready: '.today-action-rows[aria-busy=false]:not([inert])' },
  { name: 'manager-default', userId: '0199f0a0-0000-7000-8000-000000000005', entry: '/', destination: '/home',
    ready: 'fieldset:has(input[value=all]):not([disabled])' },
  { name: 'admin-default', userId: '0199f0a0-0000-7000-8000-000000000001', entry: '/', destination: '/settings',
    ready: 'main [role=tabpanel]:not([hidden]) form' },
] as const;

const requireRenderer = createRequire(new URL('../../packages/report-renderers/package.json', import.meta.url));
const { chromium }: typeof import('../../node_modules/.pnpm/node_modules/playwright/index.js') = requireRenderer('playwright');
const startLoad = loadavg();
const browser = await chromium.launch({ channel: 'chrome', headless: true });
const arms: Awaited<ReturnType<typeof readBuild>>[] = [];
const samples: Awaited<ReturnType<typeof sample>>[] = [];
const failures: { readonly label: string; readonly scenario: string; readonly trial: number; readonly error: string }[] = [];
try {
  while (args.length > 0) {
    const [label, sha, origin] = args.splice(0, 3);
    assert.ok(label && sha && /^[0-9a-f]{40}$/u.test(sha) && origin);
    arms.push(await readBuild({ label, sha, origin }));
  }
  for (let trial = 1; trial <= trialCount; trial++) {
    const order = trial % 2 === 1 ? arms : [...arms].reverse();
    for (const arm of order) {
      for (const scenario of scenarios) {
        try {
          samples.push(await sample({ arm, scenario, trial }));
        } catch (error) {
          const failure = { label: arm.label, scenario: scenario.name, trial, error: String(error) };
          failures.push(failure);
          console.error(failure);
        }
      }
    }
  }
} finally {
  await browser.close();
}
const report = { browser: browser.version(), node: process.version, platform: process.platform, arch: process.arch,
  cores: cpus().length, startLoad, endLoad: loadavg(), trialCount,
  builds: arms.map(({ label, sha, origin, entry }) => ({ label, sha, origin, entry })), samples, failures };
await writeFile(output, JSON.stringify(report, null, 2) + '\n');
assert.equal(failures.length, 0, 'Cold start failures. See ' + output);

if (arms.length === 1) {
  for (const sample of samples) {
    const login = sample.scenario === 'signed-out-login';
    const bytes = decodedBudget[sample.scenario];
    const transfer = login ? 360_000 : 680_000;
    const requests = login ? 2 : 12;
    const name = `${sample.scenario} trial ${sample.trial}`;
    for (const api of [sample.api, sample.warmApi]) {
      assert.equal(api.filter((path) => path === '/api/v1/me').length, 1, `${name}: expected a single session check`);
      assert.equal(api.filter((path) => path === '/api/v1/meta/freshness').length, login ? 0 : 1,
        `${name}: unexpected freshness request count`);
      assert.equal(api.filter((path) => path === '/api/v1/today/badge').length, login ? 0 : 1,
        `${name}: unexpected today badge request count`);
      assert.equal(api.filter((path) => path === '/api/v1/today').length, sample.scenario === 'buyer-default' ? 1 : 0,
        `${name}: unexpected today list request count`);
    }
    assert.ok(sample.jsDecodedBytes <= bytes, `${name}: ${sample.jsDecodedBytes} JS bytes exceed ${bytes}`);
    assert.ok(sample.jsTransferBytes <= transfer, `${name}: ${sample.jsTransferBytes} JS transfer bytes exceed ${transfer}`);
    assert.equal(sample.warmJsTransferBytes, 0, `${name}: repeat visit fetched JS again`);
    assert.ok(sample.scripts.length <= requests, `${name}: ${sample.scripts.length} scripts exceed ${requests}`);
  }
}

async function readBuild({ label, sha, origin }: { readonly label: string; readonly sha: string; readonly origin: string }) {
  const url = new URL(origin);
  assert.ok(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/' &&
    url.port && url.port !== '8080' && url.origin === origin, 'Use a dedicated loopback port');
  const response = await fetch(origin + '/login');
  assert.ok(response.ok);
  const html = await response.text();
  const path = html.match(/<script type="module"[^>]+src="\/([^"]+)"/u)?.[1];
  assert.ok(path, 'Expected a Vite output entry');
  const resource = await fetch(origin + '/' + path);
  assert.ok(resource.ok);
  const hash = createHash('sha256').update(new Uint8Array(await resource.arrayBuffer())).digest('hex');
  return { label, sha, entry: { path, hash }, origin };
}

async function sample({ arm, scenario, trial }: {
  readonly arm: Awaited<ReturnType<typeof readBuild>>;
  readonly scenario: typeof scenarios[number];
  readonly trial: number;
}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
  try {
    if (scenario.userId !== undefined) {
      const login = await context.request.post(arm.origin + '/api/v1/auth/dev/login', {
        data: { userId: scenario.userId, accessCode },
      });
      assert.equal(login.status(), 200);
    }
    const page = await context.newPage();
    const errors = observeErrors(page, arm.origin, scenario.userId === undefined);
    const session = await context.newCDPSession(page);
    await session.send('Performance.enable');
    const cold = await visit(page, arm, scenario);
    const { metrics } = await session.send('Performance.getMetrics');
    await session.detach();
    const runtimeMs = Object.fromEntries(metrics
      .filter(({ name }) => ['ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration'].includes(name))
      .map(({ name, value }) => [name, value * 1000]));
    assert.ok((runtimeMs['ScriptDuration'] ?? 0) > 0, 'Chrome did not report script time');
    assert.ok(cold.scripts.every(({ transferSize }) => transferSize > 0), 'Expected a cold cache');
    await page.goto('about:blank');
    const warm = await visit(page, arm, scenario);
    assert.deepEqual(errors, []);
    assert.deepEqual(warm.scripts.map(({ path }) => path).sort(), cold.scripts.map(({ path }) => path).sort(),
      'Repeat visit loaded different scripts');
    return { label: arm.label, scenario: scenario.name, trial, ...cold, runtimeMs, warmJsTransferBytes: warm.jsTransferBytes, warmApi: warm.api };
  } finally {
    await context.close();
  }
}

async function visit(page: Page, arm: Awaited<ReturnType<typeof readBuild>>, scenario: typeof scenarios[number]) {
  const readableMs = await measureReady(page, arm.origin, scenario);
  await page.waitForLoadState('networkidle');
  const resources = await readResources(page);
  const scripts = resources.filter(({ path }) => /\.js$/u.test(path));
  assert.ok(scripts.some(({ path }) => path === '/' + arm.entry.path), 'Expected JS entry was not loaded');
  assert.ok(scripts.every(({ decodedBodySize }) => decodedBodySize > 0), 'Missing script body sizes');
  const me = resources.find(({ path }) => path === '/api/v1/me');
  assert.ok(me && me.transferSize > 0, 'Session request missing');
  return { readableMs, sessionStartMs: me.startTime, scripts,
    jsDecodedBytes: scripts.reduce((total, value) => total + value.decodedBodySize, 0),
    jsTransferBytes: scripts.reduce((total, value) => total + value.transferSize, 0),
    api: resources.filter(({ path }) => path.startsWith('/api/v1/')).map(({ path }) => path) };
}

async function measureReady(page: Page, origin: string, { entry, destination, ready }: typeof scenarios[number]) {
  await page.goto(origin + entry, { waitUntil: 'commit', timeout: 12_000 });
  const mark = await page.waitForFunction(({ destination, ready }) =>
    location.pathname === destination && document.querySelector(ready)?.checkVisibility() === true,
  { destination, ready }, { timeout: 12_000 });
  await mark.dispose();
  return page.evaluate(async () => {
    await new Promise<void>((done) => window.requestAnimationFrame(() => window.requestAnimationFrame(() => done())));
    return window.performance.now();
  });
}

async function readResources(page: Page) {
  return page.evaluate(() => window.performance.getEntriesByType('resource')
    .filter((entry) => entry instanceof window.PerformanceResourceTiming)
    .filter(({ name }) => new URL(name).origin === location.origin)
    .map(({ name, startTime, decodedBodySize, encodedBodySize, transferSize, duration }) => ({
      path: new URL(name).pathname, startTime, decodedBodySize, encodedBodySize, transferSize, duration,
    })));
}

function observeErrors(page: Page, origin: string, signedOut: boolean): string[] {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('requestfailed', (request) => {
    const failure = request.failure()?.errorText;
    if (failure === 'net::ERR_ABORTED' && request.resourceType() === 'fetch') return;
    errors.push(`${request.method()} ${request.url()} ${failure}`);
  });
  page.on('response', (response) => {
    if (!response.url().startsWith(origin + '/') || response.ok()) return;
    if (signedOut && response.url() === origin + '/api/v1/me' && response.status() === 401) return;
    if (response.status() === 304) return;
    errors.push(`${response.status()} ${response.url()}`);
  });
  return errors;
}
