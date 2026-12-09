import { expect, it } from 'vitest';
import { localDate, recentMonth } from '../../packages/domain/src/index.js';

it.each([
  ['2026-03-31', '2026-02-28'],
  ['2024-03-31', '2024-02-29'],
  ['2026-05-31', '2026-04-30'],
  ['2026-01-31', '2025-12-31'],
  ['2026-10-12', '2026-09-12'],
  ['2026-11-03', '2026-10-03'],
])('近一个月结束于 %s 时起始于 %s', (to, from) => {
  expect(recentMonth(localDate(to))).toEqual({ from, to });
});
