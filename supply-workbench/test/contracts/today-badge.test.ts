import { expect, it } from 'vitest';
import { TodayBadgeSchema, type TodayBadge } from '../../packages/contracts/src/index.js';

it('今日角标公共契约只接受范围和非负整数或空值', () => {
  const available: TodayBadge = { scope: 'mine', urgent: 0 };
  const truncated: TodayBadge = { scope: 'all', urgent: null };
  expect(TodayBadgeSchema.parse(available)).toEqual(available);
  expect(TodayBadgeSchema.parse(truncated)).toEqual(truncated);
  expect(TodayBadgeSchema.parse({ scope: 'all', urgent: 1000 })).toEqual({ scope: 'all', urgent: 1000 });
  for (const invalid of [
    { scope: 'mine' }, { urgent: 1 }, { scope: 'other', urgent: 1 }, { scope: 'mine', urgent: -1 },
    { scope: 'all', urgent: 1.5 }, { scope: 'all', urgent: '1' }, { ...available, items: [] },
  ]) {
    expect(TodayBadgeSchema.safeParse(invalid).success).toBe(false);
  }
});
