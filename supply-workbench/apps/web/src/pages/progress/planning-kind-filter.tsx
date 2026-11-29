import { Button } from 'antd';
import { CheckSquare, FlagTriangleRight, Layers, ListTodo, Milestone, Package } from 'lucide-react';
import type { PlanningGroup, PlanningSource } from './planning-rows.js';

export const planningTaskKinds = {
  task: { key: 'task', label: '任务', icon: CheckSquare },
  follow_up: { key: 'follow_up', label: '跟进事项', icon: ListTodo },
  milestone: { key: 'milestone', label: '里程碑', icon: Milestone },
} as const;

const kinds = [
  { key: 'all', label: '全部', icon: Layers },
  ...Object.values(planningTaskKinds),
  { key: 'batch', label: '要货批次', icon: Package },
  { key: 'development', label: '开发节点', icon: FlagTriangleRight },
] as const;

export type PlanningKind = (typeof kinds)[number]['key'];

export function readPlanningKind(value: string | null): PlanningKind {
  return kinds.find(({ key }) => key === value)?.key ?? 'all';
}

function kindOf(source: PlanningSource): Exclude<PlanningKind, 'all'> {
  return source.kind === 'task' ? source.item.kind : source.kind;
}

export function planningKindResults(groups: readonly PlanningGroup[], selected: PlanningKind) {
  const counts: Record<PlanningKind, number> = { all: 0, task: 0, follow_up: 0, milestone: 0, batch: 0, development: 0 };
  const seen = new Set<string>();
  const visible = groups.flatMap((group) => {
    const rows = group.rows.filter(({ source, id }) => {
      const kind = kindOf(source);
      if (!seen.has(id)) {
        seen.add(id);
        counts.all++;
        counts[kind]++;
      }
      return selected === 'all' || selected === kind;
    });
    return rows.length === 0 ? [] : [{ ...group, rows }];
  });
  return { counts, visible };
}

export function PlanningKindFilter({ counts, selected, onChange }: {
  readonly counts: Record<PlanningKind, number>;
  readonly selected: PlanningKind;
  readonly onChange: (kind: PlanningKind) => void;
}) {
  const options = kinds.filter(({ key }) => key === 'all' || key === selected || counts[key] > 0);
  if (options.length === 1) return null;
  return <div className="planning-kind-filter" role="group" aria-label="排期事项类型">
    {options.map(({ key, label, icon: Icon }) => <Button key={key} type="text" aria-pressed={key === selected}
      onClick={() => onChange(key)}>
      <Icon size={15} aria-hidden="true" /><span>{label}</span><span className="planning-kind-count">{counts[key]}</span>
    </Button>)}
  </div>;
}
