import { CalendarOutlined, ClockCircleOutlined, StopOutlined, WarningOutlined } from '@ant-design/icons';
import type { ReactNode } from 'react';
import type { PlanRow } from '../../features/today/index.js';
import { TodayMetricStrip, type TodayMetricItem } from './TodayMetricStrip.js';
import { TodaySplit } from './TodaySplit.js';
import { WorkspaceAssistant } from './WorkspaceAssistant.js';
import { focusSection, workspaceRowId } from './today-focus.js';
import { matchesScheduleFilter, type ScheduleFilter } from './schedule-filter.js';

export type ScheduleSelection = {
  readonly filter: ScheduleFilter | undefined;
  readonly onLocate?: (id: string) => void;
  readonly onFilter?: (filter: ScheduleFilter | undefined) => void;
};

export function ScheduleOverview({ rows, completeRows, children, selection, onOpen }: {
  readonly rows: readonly PlanRow[];
  readonly completeRows: readonly PlanRow[];
  readonly children: ReactNode;
  readonly selection: ScheduleSelection;
  readonly onOpen: (id: string) => void;
}) {
  const metrics = scheduleMetrics(completeRows, selection);
  const shortcuts = scheduleShortcuts({ pending: rows, overdue: rows.find((row) => row.timing === 'overdue'),
    blocked: rows.find((row) => row.status === 'blocked'), dueToday: rows.find((row) => row.timing === 'today'), onOpen, onLocate: selection.onLocate });
  return <div className="today-schedule-overview">
    <div className="today-action-summary"><TodayMetricStrip items={metrics} label="排期摘要" /></div>
    <TodaySplit className="today-actions-layout" label="调整任务清单与排期助手宽度" defaultPrimary={76}
      primary={children} secondary={shortcuts.length === 0 ? null : <WorkspaceAssistant title="排期助手" hint={shortcuts[0]?.hint ?? null} shortcuts={shortcuts} />} />
  </div>;
}

function scheduleMetrics(rows: readonly PlanRow[], { filter, onFilter }: ScheduleSelection): readonly TodayMetricItem[] {
  const measures: readonly (Pick<TodayMetricItem, 'label' | 'tone' | 'icon'> & { readonly field?: ScheduleFilter })[] = [
    { label: '到期未完成', icon: <ClockCircleOutlined />, tone: 'neutral' },
    { field: 'overdue', label: '已逾期', icon: <WarningOutlined />, tone: 'danger' },
    { field: 'today', label: '今日到期', icon: <CalendarOutlined />, tone: 'warning' },
    { field: 'blocked', label: '已阻塞', icon: <StopOutlined />, tone: 'attention' },
  ];
  return measures.map(({ field, ...measure }) => {
    const value = rows.filter((row) => matchesScheduleFilter(row, field)).length;
    const isActive = filter === field;
    return { ...measure, key: field ?? 'pending', value, unit: ' 项',
      ...(onFilter !== undefined && (value > 0 || isActive) ? { action: { isActive, select: () => onFilter(isActive ? undefined : field) } } : {}) };
  });
}

function scheduleShortcuts({ pending, overdue, blocked, dueToday, onOpen, onLocate }: {
  readonly pending: readonly PlanRow[];
  readonly overdue: PlanRow | undefined;
  readonly blocked: PlanRow | undefined;
  readonly dueToday: PlanRow | undefined;
  readonly onOpen: (id: string) => void;
  readonly onLocate: ScheduleSelection['onLocate'];
}) {
  const locate = (row: PlanRow) => {
    if (onLocate === undefined) focusSection(workspaceRowId(row.id));
    else onLocate(row.id);
  };
  const shortcuts = [];
  if (overdue) shortcuts.push({ label: '定位逾期任务', hint: '先与负责人核对逾期任务的进展。', run: () => locate(overdue) });
  if (blocked) shortcuts.push({ label: '查看受阻任务详情', hint: '先查看受阻任务的处理记录和前置依赖。', run: () => {
    focusSection(workspaceRowId(blocked.id));
    onOpen(blocked.id);
  } });
  const urgent = pending.find((row) => row.isHighPriority && row.id !== overdue?.id && row.id !== blocked?.id);
  if (urgent) shortcuts.push({ label: '定位高优先任务', hint: '先跟进高优先级任务。', run: () => locate(urgent) });
  if (shortcuts.length === 0 && dueToday) {
    shortcuts.push({ label: '定位今日到期任务', hint: '先核对今日到期任务的完成进展。', run: () => locate(dueToday) });
  }
  return shortcuts;
}
