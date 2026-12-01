import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export function syntheticDatabase() {
  const url = new URL(process.env.DATABASE_URL ?? '');
  if (!['postgres:', 'postgresql:'].includes(url.protocol) ||
      url.hostname !== '127.0.0.1' ||
      !/^\/sw_perf_[a-z0-9_]+$/u.test(url.pathname)) {
    throw new Error('Performance measurement requires a loopback sw_perf_* database');
  }
  return url;
}

export function postgres() {
  return createRequire(resolve('packages/persistence/package.json'))('pg');
}
