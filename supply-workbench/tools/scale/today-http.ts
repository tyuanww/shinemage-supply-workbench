import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { on } from 'node:events';
import type { HttpApp } from '../../apps/server/src/http/app.js';
import type { measurePostgres } from './metrics.js';
import { latencyPercentiles, readTodayResponses, requests, responseDigest, runLoad, todayFixture, urls } from './today-load.js';

const warmupRounds = 2;
const measuredRounds = 5;
const memoryIntervalMs = 25;
const loopback = '127.0.0.1';

type Measure = ReturnType<typeof measurePostgres>;
type HttpLoad = Awaited<ReturnType<typeof runHttpLoad>>;
type ClientMessage =
  | { type: 'ready'; responses: ReturnType<typeof summarizeResponses> }
  | { type: 'round'; load: HttpLoad };

export async function benchmarkTodayHttp({ app, measure }: { readonly app: HttpApp; readonly measure: Measure }) {
  await app.listen({ host: loopback, port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address === 'object' && address.address === loopback);
  const client = fork(import.meta.filename, [String(address.port)], { env: { LC_ALL: 'C', TZ: 'UTC' } });
  const exited = new Promise<number | null>((resolve) => {
    client.once('exit', resolve).once('error', () => resolve(null));
  });
  const messages = on(client, 'message', { close: ['disconnect', 'exit'] });
  const receive = async () => {
    const message: ClientMessage | undefined = (await messages.next()).value?.[0];
    assert.ok(message, 'Today HTTP client exited before reporting its result');
    return message;
  };
  try {
    const ready = await receive();
    assert.equal(ready.type, 'ready');
    const rounds = [];
    for (let round = 1; round <= measuredRounds; round++) {
      const { latency, ...report } = await measureRound({ round, measure, runClient: async () => {
        client.send('run');
        const message = await receive();
        assert.equal(message.type, 'round');
        return message.load;
      } });
      rounds.push({ ...report, latency });
      console.log(JSON.stringify({ kind: 'today-http-round', round, responses: ready.responses, ...report }));
    }
    if (client.connected) client.disconnect();
    assert.equal(await exited, 0, 'Today HTTP client failed to exit');
    console.log(JSON.stringify(summarizeRounds(rounds)));
  } finally {
    await messages.return?.();
    if (client.exitCode === null && client.signalCode === null) client.kill();
    await exited;
  }
}

async function measureRound({ round, measure, runClient }: {
  readonly round: number;
  readonly measure: Measure;
  readonly runClient: () => Promise<HttpLoad>;
}) {
  let sample: Awaited<ReturnType<typeof measureServer>> | undefined;
  const sql = await measure(`today-http-${round}`, async () => { sample = await measureServer(runClient); });
  assert.ok(sample);
  return { ...sample.load, server: sample.server, sql };
}

async function measureServer(work: () => Promise<HttpLoad>) {
  let sampleCount = 0;
  let peakRssBytes = 0;
  let peakHeapBytes = 0;
  const sample = () => {
    const { rss, heapUsed } = process.memoryUsage();
    peakRssBytes = Math.max(peakRssBytes, rss);
    peakHeapBytes = Math.max(peakHeapBytes, heapUsed);
    sampleCount++;
  };
  sample();
  const timer = setInterval(sample, memoryIntervalMs);
  const started = process.cpuUsage();
  try {
    const load = await work();
    const cpu = process.cpuUsage(started);
    sample();
    return { load, server: { cpuUs: cpu.user + cpu.system, peakRssBytes, peakHeapBytes, sampleCount } };
  } finally {
    clearInterval(timer);
  }
}

function range(values: readonly number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  return { min: sorted.at(0), median: sorted.at(Math.floor(sorted.length / 2)), max: sorted.at(-1) };
}

function summarizeResponses(expected: readonly string[]) {
  return expected.map((body, index) => ({ url: urls[index], bytes: Buffer.byteLength(body), sha256: responseDigest(body) }));
}

async function runClient() {
  assert.ok(process.send, 'Use pnpm bench:today');
  const port = process.argv[2];
  assert.ok(process.argv.length === 3 && port && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65_535, 'Expected a loopback port');
  const commands = on(process, 'message', { close: ['disconnect'] });
  const read = await authenticate(`http://${loopback}:${port}`);
  const expected = await readTodayResponses(read);
  for (let round = 0; round < warmupRounds; round++) await runHttpLoad({ read, expected });
  process.send({ type: 'ready', responses: summarizeResponses(expected) } satisfies ClientMessage);
  for await (const [command] of commands) {
    assert.equal(command, 'run');
    const load = await runHttpLoad({ read, expected });
    process.send({ type: 'round', load } satisfies ClientMessage);
  }
}

async function authenticate(origin: string) {
  const { buyer, accessCode } = todayFixture;
  const response = await fetch(`${origin}/api/v1/auth/dev/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: buyer, accessCode }),
    redirect: 'error', signal: AbortSignal.timeout(30_000),
  });
  assert.equal(response.status, 200, 'Today HTTP login failed');
  await response.text();
  const cookie = response.headers.getSetCookie()[0]?.split(';')[0];
  assert.ok(cookie, 'Today HTTP login did not return a session cookie');
  return async (url: string) => {
    const res = await fetch(origin + url, { headers: { cookie }, redirect: 'error', signal: AbortSignal.timeout(30_000) });
    assert.equal(res.status, 200, url);
    return res.text();
  };
}

function summarizeRounds(rounds: readonly Awaited<ReturnType<typeof measureRound>>[]) {
  const latencyByRoute = urls.map((url) => {
    const samples = rounds.flatMap((round) => round.latency[url] ?? []);
    assert.equal(samples.length, measuredRounds * requests / urls.length);
    return { url, requests: samples.length, ...latencyPercentiles(samples) };
  });
  return {
    kind: 'today-http-summary', warmupRounds, measuredRounds, latencyUnit: 'ms', memoryIntervalMs, latencyByRoute,
    p50: range(rounds.map((round) => round.p50)), p95: range(rounds.map((round) => round.p95)),
    p99: range(rounds.map((round) => round.p99)), serverCpuUs: range(rounds.map((round) => round.server.cpuUs)),
  };
}

async function runHttpLoad({ read, expected }: { readonly read: (url: string) => Promise<string>; readonly expected: readonly string[] }) {
  const times = new Map<string, number[]>(urls.map((url) => [url, []]));
  const started = process.cpuUsage();
  const load = await runLoad({ read, expected, sample: (url, ms) => {
    const samples = times.get(url);
    assert.ok(samples);
    samples.push(ms);
  } });
  const cpu = process.cpuUsage(started);
  const successfulRequestsByRoute = Object.fromEntries([...times].map(([url, samples]) => [url, samples.length]));
  assert.deepEqual(urls.map((url) => successfulRequestsByRoute[url]), urls.map(() => requests / urls.length));
  return { ...load, successfulRequests: load.requests, successfulRequestsByRoute,
    latency: Object.fromEntries(times), clientCpuUs: cpu.user + cpu.system };
}

if (process.argv[1] === import.meta.filename) await runClient();
