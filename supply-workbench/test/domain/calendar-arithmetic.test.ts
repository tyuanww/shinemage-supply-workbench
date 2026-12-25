import { expect, it } from 'vitest';
import { addDays, businessDay, compareDates, diffDays, localDate, weekStart } from '../../packages/domain/src/index.js';

it.each([
  { from: '0001-01-01', days: 1, to: '0001-01-02' },
  { from: '0099-12-31', days: 1, to: '0100-01-01' },
  { from: '0100-02-28', days: 1, to: '0100-03-01' },
  { from: '1600-01-01', days: 146097, to: '2000-01-01' },
  { from: '0001-01-01', days: 3652058, to: '9999-12-31' },
])('公历 $from 加 $days 天到 $to，可减回原日', ({ from, days, to }) => {
  const start = localDate(from);
  const end = localDate(to);
  expect(addDays(start, days)).toBe(end);
  expect(addDays(end, -days)).toBe(start);
  expect(compareDates(end, start)).toBe(1);
  expect(diffDays(end, start)).toBe(days);
  expect(diffDays(start, end)).toBe(-days);
});

it('日期运算拒绝年份零和溢出范围的偏移', () => {
  const start = localDate('0001-01-01');
  const end = localDate('9999-12-31');
  const yearZero = localDate('0000-12-31');
  expect(() => diffDays(start, yearZero)).toThrow('业务日超出范围');
  expect(() => diffDays(yearZero, end)).toThrow('业务日超出范围');
  expect(() => addDays(yearZero, 1)).toThrow('业务日超出范围');
  expect(() => addDays(start, -Number.MAX_SAFE_INTEGER)).toThrow('业务日超出范围');
  expect(() => addDays(end, Number.MAX_VALUE)).toThrow('业务日超出范围');
});

it('公历范围两端都按周一分周', () => {
  expect(weekStart(localDate('0001-01-07'))).toBe('0001-01-01');
  expect(weekStart(localDate('9999-12-31'))).toBe('9999-12-27');
});

it('切换时区和从非法时区恢复时按指定时区取业务日', () => {
  const instant = '2026-10-11T16:00:00.000Z';
  expect(businessDay(instant, 'Asia/Shanghai')).toBe('2026-10-12');
  expect(businessDay(instant, 'UTC')).toBe('2026-10-11');
  expect(() => businessDay(instant, '不存在/时区')).toThrow('业务日无法从时区算出');
  expect(businessDay(instant, 'UTC')).toBe('2026-10-11');
  expect(businessDay(instant, 'Asia/Shanghai')).toBe('2026-10-12');
});

it('同一时区在夏令时切换前后使用各时刻对应的偏移', () => {
  const zone = 'America/New_York';
  expect(businessDay('2026-03-08T04:30:00.000Z', zone)).toBe('2026-03-07');
  expect(businessDay('2026-03-09T04:30:00.000Z', zone)).toBe('2026-03-09');
  expect(businessDay('2026-11-01T04:30:00.000Z', zone)).toBe('2026-11-01');
  expect(businessDay('2026-11-02T04:30:00.000Z', zone)).toBe('2026-11-01');
});
