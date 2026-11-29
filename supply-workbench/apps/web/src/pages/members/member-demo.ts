import type { ProjectProgressGroupView } from '@sw/contracts';
import type { BuyerInput } from '../../features/performance/index.js';

export type MemberDemoRow = {
  readonly id: string;
  readonly name: string;
  readonly buyer?: BuyerInput;
  readonly plan?: ProjectProgressGroupView;
};

export function memberDemoRows(input: {
  readonly buyers: readonly BuyerInput[];
  readonly plans: readonly ProjectProgressGroupView[];
}): readonly MemberDemoRow[] {
  const members = new Map<string, MemberDemoRow>();
  for (const buyer of input.buyers) {
    members.set(buyer.buyerId, { id: buyer.buyerId, name: buyer.name ?? '未登记姓名', buyer });
  }
  for (const plan of input.plans) {
    if (plan.key === 'unassigned') continue;
    const previous = members.get(plan.key);
    members.set(plan.key, {
      id: plan.key,
      name: previous?.buyer?.name ?? plan.label,
      ...(previous?.buyer === undefined ? {} : { buyer: previous.buyer }),
      plan,
    });
  }
  return [...members.values()].sort((left, right) => left.name.localeCompare(right.name, 'zh-CN') || left.id.localeCompare(right.id));
}
