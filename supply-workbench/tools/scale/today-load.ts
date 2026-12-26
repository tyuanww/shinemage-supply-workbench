import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { PersonalTodayResponseSchema, TodayPageResponseSchema } from '../../packages/contracts/src/today-views.js';

export const todayFixture = { buyer: '0199f0a0-0000-7000-8000-000000000002', accessCode: 'test', ownOrders: 500 };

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

export function responseDigest(body: string) {
  return createHash('sha256').update(body).digest('hex');
}

export async function runLoad({ read, expected, sample }: Workload & { readonly sample?: (url: string) => void }) {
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
      latency.push(performance.now() - start);
      assert.equal(body === expected[index], true, url);
      sample?.(url);
    }
  }
  const results = await Promise.allSettled(Array.from({ length: workers }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.equal(latency.length, requests);
  latency.sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(latency[Math.ceil(p * requests) - 1] ?? 0);
  const rps = Math.round(requests * 1000 / (performance.now() - started));
  return { workers, requests, rps, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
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
