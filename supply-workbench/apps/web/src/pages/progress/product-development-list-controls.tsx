import { Select } from 'antd';
import { ArrowDownWideNarrow } from 'lucide-react';
import type { DevelopmentProjectView } from './product-development-model.js';

const views = {
  projects: { value: 'projects', label: '项目清单' },
  list: { value: 'list', label: '明细' },
  gantt: { value: 'gantt', label: '甘特图' },
} as const;

export type OverviewView = keyof typeof views;

export function developmentOverviewViews({ requested, isManagement, isCoordinating, isPhone, isMine }: {
  readonly requested: string | null; readonly isManagement: boolean; readonly isCoordinating: boolean;
  readonly isPhone: boolean; readonly isMine: boolean;
}) {
  const legacyView = requested === 'cards' ? 'list' : requested;
  if (isCoordinating) return pickView(legacyView, { options: [views.list, views.gantt], fallback: 'list' });
  if (isManagement) return pickView(legacyView === 'list' ? 'projects' : legacyView, { options: [views.projects, views.gantt], fallback: 'projects' });
  const defaultView = isPhone ? 'list' : isMine ? 'projects' : 'gantt';
  return pickView(legacyView, { options: [views.projects, views.list, views.gantt], fallback: defaultView });
}

function pickView(requested: string | null, { options, fallback }: { options: (typeof views)[OverviewView][]; fallback: OverviewView }) {
  return { options, view: options.find(({ value }) => value === requested)?.value ?? fallback };
}

const sortOptions = [
  { value: 'priority', label: '节点风险优先' },
  { value: 'next', label: '下一节点最早' },
  { value: 'requirement', label: '项目要求日最早' },
] as const;
type ProjectSort = (typeof sortOptions)[number]['value'];

export function readProjectSort(value: string | null): ProjectSort {
  return sortOptions.find((item) => item.value === value)?.value ?? 'priority';
}

export function sortedProjects(projects: readonly DevelopmentProjectView[], sort: ProjectSort) {
  if (sort === 'priority') return projects;
  const date = (row: DevelopmentProjectView) => sort === 'next' ? row.next?.node.plannedEnd : row.project.progress?.requirement?.date;
  return [...projects].sort((left, right) => {
    const a = date(left);
    const b = date(right);
    if (a === undefined) return b === undefined ? 0 : 1;
    return b === undefined ? -1 : a.localeCompare(b);
  });
}

export function ProjectSortPicker({ value, write }: {
  readonly value: ProjectSort; readonly write: (key: string, value: string | null) => void;
}) {
  return <Select<ProjectSort> aria-label="项目清单排序" className="development-project-sort"
    prefix={<ArrowDownWideNarrow size={15} aria-hidden="true" />} options={[...sortOptions]} value={value}
    onChange={(next) => write('developmentSort', next === 'priority' ? null : next)} />;
}
