import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export const urls = [
  '/api/v1/today?scope=mine&includePending=true&pageSize=50&page=1&reasons=unshipped',
  '/api/v1/today/personal?page=1&pageSize=50',
] as const;
const workers = 12;
export const requests = 120;

export async function load({ read, expected, pool }: {
  readonly read: (url: string) => Promise<string>;
  readonly expected: readonly string[];
  readonly pool: { readonly waitingCount: number };
}) {
  const latency: number[] = [];
  const started = performance.now();
  let peakRss = 0;
  let peakHeap = 0;
  let waiting = 0;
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
      const memory = process.memoryUsage();
      peakRss = Math.max(peakRss, memory.rss);
      peakHeap = Math.max(peakHeap, memory.heapUsed);
      waiting = Math.max(waiting, pool.waitingCount);
    }
  }
  const results = await Promise.allSettled(Array.from({ length: workers }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
  assert.equal(latency.length, requests);
  latency.sort((a, b) => a - b);
  const percentile = (p: number) => Math.round(latency[Math.ceil(p * requests) - 1] ?? 0);
  const rps = Math.round(requests * 1000 / (performance.now() - started));
  const responses = expected.map((body) => createHash('sha256').update(body).digest('hex'));
  console.log(JSON.stringify({ workers, requests, rps, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), peakRss, peakHeap, waiting, responses }));
}
