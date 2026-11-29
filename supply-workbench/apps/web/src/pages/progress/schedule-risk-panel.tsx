import { Button, Card, Drawer, Empty, Flex, Pagination, Table, Typography, type TableColumnsType } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import type { ProjectProgress, ProjectProgressGroupView } from '@sw/contracts';
import { useShellViewport } from '../../features/shell/index.js';
import { workItemStatusLabel } from '../../features/today/index.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { MetricStrip, type MetricItem } from '../../shared/ui/analytics.js';
import { StatusTag } from '../../shared/ui/widgets.js';
import { ViewSwitch } from '../../shared/ui/view-switch.js';
import { drawerWide, space, statusColor, text } from '../../theme/tokens.js';
import { scheduleRiskTaskPath } from '../../features/progress/index.js';
import { riskHistoryIndex } from './schedule-risk-history.js';
import './progress-presentation.css';

const DIMENSIONS = { all: '全部维度', owner: '负责人', supplier: '供应商', factory: '工厂' } as const;
type Dimension = keyof typeof DIMENSIONS;
type ProgressRow = ProjectProgressGroupView & { readonly dimension: Exclude<Dimension, 'all'> };
const dimensionOptions = (['all', 'owner', 'supplier', 'factory'] as const).map((value) => ({ value, label: DIMENSIONS[value] }));
type ProgressTask = NonNullable<ProjectProgress['details']>['tasks'][number];
type Risk = 'overdue' | 'blocked';
type Selection = { readonly kind: Risk } | { readonly kind: 'group'; readonly key: string; readonly risk: Risk | null };
type Tasks = { readonly title: string; readonly rows: readonly ProgressTask[] };

const GROUPS_PER_PAGE = 20;
const TASKS_PER_PAGE = 10;

const RISK_LABEL = { overdue: '逾期', blocked: '阻塞' } satisfies Record<Risk, string>;

export function ScheduleRiskPanel({ project, scopeLabels, isFiltered }: {
  readonly project: ProjectProgress; readonly scopeLabels: readonly string[]; readonly isFiltered: boolean;
}): ReactNode {
  const isPhone = useShellViewport().band === 'phone';
  const filters = useRiskSelection(project);
  return (
    <Flex vertical gap={space[3]}>
      {project.total === 0 ? <EmptyProgress isFiltered={isFiltered} /> : <>
        <MetricStrip ariaLabel="排期任务进度指标" items={[
          { key: 'total', label: '任务总数', value: project.total, tone: 'neutral', hint: '与所选周期重叠的任务' },
          { key: 'done', label: '已完成', value: project.done, tone: 'success', hint: rateText(project.completionRate) },
          riskMetric({ project, kind: 'overdue', onSelect: filters.select }),
          riskMetric({ project, kind: 'blocked', onSelect: filters.select }),
        ]} />
        <Card size="small" className="progress-risk-results" title={<Flex align="baseline" wrap gap={space[1]}>
          <Typography.Title level={2}>任务分布</Typography.Title>
          <Typography.Text type="secondary">{project.details === undefined ? `${project.total} 条任务` : `状态截至 ${project.details.asOf}`}</Typography.Text>
        </Flex>}
        extra={<ViewSwitch<Dimension> aria-label="分组维度" value={filters.dimension} options={dimensionOptions}
          onChange={filters.selectDimension} />}>
          <Table<ProgressRow> className="progress-list-table" rowKey="key" size="small" {...tableScroll(isPhone)}
            pagination={{ pageSize: GROUPS_PER_PAGE, current: filters.groupPage,
              hideOnSinglePage: true, showSizeChanger: false, onChange: (page) => filters.selectPage({ key: 'groupPage', page }) }}
            dataSource={filters.groups} columns={groupColumns({ isPhone, dimension: filters.dimension, onSelect: filters.select })}
            locale={{ emptyText: '所选维度没有任务' }} />
        </Card>
      </>}
      <TaskList filters={filters} project={project} scopeLabels={scopeLabels} />
    </Flex>
  );
}

function useRiskSelection(project: ProjectProgress) {
  const [params, setParams] = useSearchParams();
  const { state } = useLocation();
  const dimension = dimensionOptions.find(({ value }) => value === params.get('dimension'))?.value ?? 'all';
  const selection = riskSelection(params.get('risk'), params.get('riskGroup'));
  const groups = rowsOf(project);
  const visibleGroups = dimension === 'all' ? groups : groups.filter((group) => group.dimension === dimension);
  const tasks = project.total === 0 ? null : tasksOf({ selection, groups, project });
  const groupPage = pageOf(params.get('groupPage'), { count: visibleGroups.length, pageSize: GROUPS_PER_PAGE });
  const taskPage = pageOf(params.get('riskPage'), { count: tasks?.rows.length ?? 0, pageSize: TASKS_PER_PAGE });
  const fixed = new URLSearchParams(params);
  writePage(fixed, { key: 'groupPage', page: groupPage });
  writePage(fixed, { key: 'riskPage', page: taskPage });
  if (tasks === null) clearSelection(fixed);
  const current = params.toString();
  const canonical = fixed.toString();
  useEffect(() => {
    if (canonical !== current) setParams(canonical, { replace: true, preventScrollReset: true, state });
  }, [canonical, current, setParams, state]);
  const select = (next: Selection | null): void =>
    setParams(withRiskSelection(canonical, next), { replace: true, preventScrollReset: true });
  const selectDimension = (value: Dimension): void => {
    const search = new URLSearchParams(canonical);
    if (value === 'all') search.delete('dimension');
    else search.set('dimension', value);
    search.delete('groupPage');
    setParams(search, { replace: true, preventScrollReset: true });
  };
  const selectPage = (change: PageChange): void => {
    const search = new URLSearchParams(canonical);
    writePage(search, change);
    setParams(search, { replace: true, preventScrollReset: true });
  };
  return { dimension, groups: visibleGroups, tasks, groupPage, taskPage, params: fixed, select, selectDimension, selectPage };
}

function clearSelection(params: URLSearchParams): void {
  for (const key of ['risk', 'riskGroup', 'riskPage']) params.delete(key);
}

function withRiskSelection(search: string, selection: Selection | null) {
  const params = new URLSearchParams(search);
  clearSelection(params);
  if (selection === null) return params;
  if (selection.kind === 'group') params.set('riskGroup', selection.key);
  const risk = selection.kind === 'group' ? selection.risk : selection.kind;
  if (risk !== null) params.set('risk', risk);
  return params;
}

function riskSelection(rawRisk: string | null, group: string | null): Selection | null {
  const risk = rawRisk === 'overdue' || rawRisk === 'blocked' ? rawRisk : null;
  if (group !== null) return { kind: 'group', key: group, risk };
  return risk === null ? null : { kind: risk };
}

function pageOf(raw: string | null, { count, pageSize }: { readonly count: number; readonly pageSize: number }): number {
  const page = Number(raw);
  const lastPage = Math.max(1, Math.ceil(count / pageSize));
  return Number.isSafeInteger(page) && page > 0 ? Math.min(page, lastPage) : 1;
}

type PageChange = { readonly key: 'groupPage' | 'riskPage'; readonly page: number };

function writePage(params: URLSearchParams, { key, page }: PageChange): void {
  if (page === 1) params.delete(key);
  else params.set(key, String(page));
}

function EmptyProgress({ isFiltered }: { readonly isFiltered: boolean }) {
  return <Card>
    <Empty description={isFiltered ? '所选期间和筛选范围内没有排期任务，可调整统计期间或返回排期更改筛选。'
      : '所选期间没有排期任务，可调整统计期间。'} />
  </Card>;
}

function riskMetric({ project, kind, onSelect }: {
  readonly project: ProjectProgress; readonly kind: Risk; readonly onSelect: (selection: Selection) => void;
}): MetricItem {
  return {
    key: kind, label: RISK_LABEL[kind], value: project[kind], tone: kind === 'overdue' ? 'danger' : 'warning',
    ...(project.details === undefined ? {} : { hint: '查看任务', action: { select: () => onSelect({ kind }) } }),
  };
}

function rowsOf(project: ProjectProgress): ProgressRow[] {
  return [
    ...project.byOwner.map((row) => ({ ...row, key: `owner:${row.key}`, dimension: 'owner' as const })),
    ...project.bySupplier.map((row) => ({ ...row, key: `supplier:${row.key}`, dimension: 'supplier' as const })),
    ...project.byFactory.map((row) => ({ ...row, key: `factory:${row.key}`, dimension: 'factory' as const })),
  ];
}

type SelectGroup = (selection: Selection) => void;

function groupColumns({ isPhone, dimension, onSelect }: {
  readonly isPhone: boolean; readonly dimension: Dimension; readonly onSelect: SelectGroup;
}): TableColumnsType<ProgressRow> {
  if (isPhone) return [{ title: '分组及任务数', key: 'summary', rowScope: 'row', render: (_, row) => <Flex vertical>
    {dimension === 'all' ? <Typography.Text type="secondary">{DIMENSIONS[row.dimension]}</Typography.Text> : null}
    <GroupAction row={row} onSelect={onSelect} />
    <span>任务 {row.total} · 完成 {row.done} · 完成率 {rateText(row.completionRate)}</span>
    <Flex wrap align="center" gap={space[1]}>
      <GroupRisk row={row} risk="blocked" onSelect={onSelect} withLabel />
      <GroupRisk row={row} risk="overdue" onSelect={onSelect} withLabel />
    </Flex>
  </Flex> }];
  const dimensionColumn: TableColumnsType<ProgressRow> = dimension === 'all'
    ? [{ title: '维度', dataIndex: 'dimension', width: 88, render: (_, row) => DIMENSIONS[row.dimension] }] : [];
  return [
    ...dimensionColumn,
    { title: dimension === 'all' ? '对象' : DIMENSIONS[dimension], dataIndex: 'label', rowScope: 'row',
      render: (_, row) => <GroupAction row={row} onSelect={onSelect} /> },
    { title: '阻塞', dataIndex: 'blocked', align: 'right', render: (_, row) => <GroupRisk row={row} risk="blocked" onSelect={onSelect} /> },
    { title: '逾期', dataIndex: 'overdue', align: 'right', render: (_, row) => <GroupRisk row={row} risk="overdue" onSelect={onSelect} /> },
    { title: '任务总数', dataIndex: 'total', align: 'right' },
    { title: '完成', dataIndex: 'done', align: 'right' },
    { title: '完成率', dataIndex: 'completionRate', align: 'right', render: (value: number | null) => rateText(value) },
  ];
}

function GroupAction({ row, onSelect }: { readonly row: ProgressRow; readonly onSelect: SelectGroup }): ReactNode {
  return row.itemIds === undefined ? <Typography.Text strong>{row.label}</Typography.Text> : (
    <Button type="link" className="risk-group-name" aria-haspopup="dialog" aria-label={`查看${DIMENSIONS[row.dimension]} ${row.label}的任务`}
      onClick={() => onSelect({ kind: 'group', key: row.key, risk: null })}>{row.label}</Button>
  );
}

function GroupRisk({ row, risk, onSelect, withLabel = false }: {
  readonly row: ProgressRow; readonly risk: Risk; readonly onSelect: SelectGroup; readonly withLabel?: boolean;
}) {
  const value = row[risk];
  const label = RISK_LABEL[risk];
  const display = withLabel ? `${label} ${value}` : value;
  if (value === 0 || row.itemIds === undefined) return <span style={{ color: text.secondary }}>{display}</span>;
  return <Button type="link" className="risk-group-count" aria-haspopup="dialog"
    aria-label={`查看${DIMENSIONS[row.dimension]} ${row.label}的 ${value} 项${label}任务`}
    style={{ color: statusColor[risk === 'blocked' ? 'warning' : 'danger'].text }}
    onClick={() => onSelect({ kind: 'group', key: row.key, risk })}>{display}</Button>;
}

function tasksOf({ project, selection, groups }: {
  readonly project: ProjectProgress; readonly selection: Selection | null; readonly groups: readonly ProgressRow[];
}): Tasks | null {
  if (selection === null || project.details === undefined) return null;
  const { tasks } = project.details;
  if (selection.kind !== 'group') {
    const kind = selection.kind;
    return { title: `${RISK_LABEL[kind]}任务`, rows: tasks.filter((task) => matchesRisk(task, kind)) };
  }
  const group = groups.find((row) => row.key === selection.key);
  if (group?.itemIds === undefined) return null;
  const ids = new Set(group.itemIds);
  const { risk } = selection;
  const label = `${DIMENSIONS[group.dimension]} · ${group.label}`;
  return { title: risk === null ? label : `${label} · ${RISK_LABEL[risk]}任务`,
    rows: tasks.filter((task) => ids.has(task.item.id) && (risk === null || matchesRisk(task, risk))) };
}

function matchesRisk(task: ProgressTask, risk: Risk): boolean {
  return risk === 'overdue' ? task.overdue : task.item.status === 'blocked';
}

function TaskList({ filters, project, scopeLabels }: {
  readonly filters: ReturnType<typeof useRiskSelection>; readonly project: ProjectProgress;
  readonly scopeLabels: readonly string[];
}) {
  const [isOpened, setOpened] = useState(false);
  const { tasks } = filters;
  return <Drawer title={tasks?.title ?? '排期任务'} size={`min(${drawerWide}px, 100vw)`} open={tasks !== null}
    closable={{ 'aria-label': '关闭排期任务清单' }} focusable={{ trap: true, focusTriggerAfterClose: true }}
    onClose={() => filters.select(null)} afterOpenChange={setOpened}>
    {tasks === null ? null : <TaskRows tasks={tasks} from={project.from} to={project.to} isOpened={isOpened}
      scopeLabels={scopeLabels} params={filters.params} page={filters.taskPage} onPage={(page) => filters.selectPage({ key: 'riskPage', page })} />}
  </Drawer>;
}

function TaskRows({ tasks, from, to, scopeLabels, isOpened, params, page, onPage }: {
  readonly tasks: Tasks; readonly from: string; readonly to: string; readonly isOpened: boolean;
  readonly scopeLabels: readonly string[]; readonly params: URLSearchParams; readonly page: number; readonly onPage: (page: number) => void;
}): ReactNode {
  useDetailReturnFocus(isOpened && tasks.rows.length > 0, { allowContainerFocus: true });
  const groups = taskStatusGroups(tasks.rows, page);
  return <Flex vertical gap="middle">
    <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
      {from} 至 {to} · {scopeLabels.join(' · ')} · {tasks.rows.length} 条任务
    </Typography.Text>
    {groups.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="所选期间没有符合条件的任务" /> : null}
    {groups.map(({ status, rows, total }) => <section key={status} className="risk-task-group">
      <h3>{workItemStatusLabel(status)} <span>{total}</span></h3>
      <ul>{rows.map((task) => <li key={task.item.id}>
        <RiskTaskLink task={task} to={scheduleRiskTaskPath({ id: task.item.id,
          anchor: task.item.plannedEnd < to ? task.item.plannedEnd : to, search: params })} />
        <TaskDates item={task.item} />
        <TaskScope item={task.item} />
      </li>)}</ul>
    </section>)}
    {tasks.rows.length > TASKS_PER_PAGE ? <Pagination className="risk-task-pages" size="small" current={page}
      pageSize={TASKS_PER_PAGE} total={tasks.rows.length} showSizeChanger={false} onChange={onPage} /> : null}
  </Flex>;
}

function tableScroll(isPhone: boolean) {
  return isPhone ? {} : { scroll: { x: 'max-content' } };
}

const TASK_STATUS_PRIORITY = {
  blocked: 0, in_progress: 1, planned: 2, done: 3, cancelled: 4,
} satisfies Record<ProgressTask['item']['status'], number>;

function taskStatusGroups(rows: readonly ProgressTask[], page: number) {
  const groups = new Map<ProgressTask['item']['status'], ProgressTask[]>();
  for (const task of rows) {
    const group = groups.get(task.item.status);
    if (group === undefined) groups.set(task.item.status, [task]);
    else group.push(task);
  }
  let offset = (page - 1) * TASKS_PER_PAGE;
  let slots = TASKS_PER_PAGE;
  const ordered = [...groups].sort(([left], [right]) => TASK_STATUS_PRIORITY[left] - TASK_STATUS_PRIORITY[right]);
  return ordered.flatMap(([status, group]) => {
    const visible = group.slice(offset, offset + slots);
    offset = Math.max(0, offset - group.length);
    slots -= visible.length;
    return visible.length === 0 ? [] : [{ status, rows: visible, total: group.length }];
  });
}

function RiskTaskLink({ task: { item, overdue }, to }: { readonly task: ProgressTask; readonly to: string }): ReactNode {
  const focus = useDetailFocusLink(to);
  const { key } = useLocation();
  const sourceIndex = riskHistoryIndex(key);
  const state = sourceIndex === null ? focus.state : { ...focus.state, riskSourceIndex: sourceIndex };
  return <Flex vertical gap={space[0]}>
    <Link to={to} {...focus} state={state} className="risk-task-link">{item.title}</Link>
    {overdue ? <span><StatusTag status="overdue" label="逾期" /></span> : null}
  </Flex>;
}

function TaskDates({ item }: { readonly item: ProgressTask['item'] }): ReactNode {
  return <Flex vertical>
    <span>开始 <time dateTime={item.plannedStart}>{item.plannedStart}</time></span>
    <span>到期 <time dateTime={item.plannedEnd}>{item.plannedEnd}</time></span>
  </Flex>;
}

function TaskScope({ item }: { readonly item: ProgressTask['item'] }): ReactNode {
  return <Flex vertical style={{ overflowWrap: 'anywhere' }}>
    <span>负责人 {item.ownerName ?? '未分配'}</span>
    <span>供应商 {item.supplierName ?? '未关联'} · 工厂 {item.factoryName ?? '未关联'}</span>
    {item.orderLine === null ? null : <span>
      {item.orderLine.poRaw ?? item.orderLine.nameRaw ?? item.orderLine.id}{item.batch === null ? '' : ` · 批次 #${item.batch.seq}`}
    </span>}
  </Flex>;
}

function rateText(value: number | null): string {
  return value === null ? '—' : `${Math.round(value * 100)}%`;
}
