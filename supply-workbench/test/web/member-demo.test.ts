import { expect, it } from 'vitest';
import type { ProjectProgressGroupView } from '../../packages/contracts/src/index.js';
import type { BuyerInput } from '../../apps/web/src/features/performance/index.js';
import { memberDemoRows } from '../../apps/web/src/pages/members/member-demo.js';

it('按账户归并采购和排期，区分同名成员并跳过未分派事项', () => {
  const buyer: BuyerInput = {
    buyerId: 'buyer-1', name: '同名', openBatches: 4, overdue: 2, dueToday: 0, missingDate: 0,
    openLines: 3, openExceptions: 0, followUpsInPeriod: 1,
  };
  const plan: ProjectProgressGroupView = {
    key: 'buyer-1', label: '同名', total: 3, done: 1, overdue: 1, blocked: 1, completionRate: 1 / 3,
  };
  const other = { ...plan, key: 'buyer-2' };
  const rows = memberDemoRows({ buyers: [buyer], plans: [other, plan, { ...plan, key: 'unassigned', label: '未分派' }] });
  expect(rows).toEqual([
    { id: 'buyer-1', name: '同名', buyer, plan },
    { id: 'buyer-2', name: '同名', plan: other },
  ]);
});
