import { Alert, Button, Card, Descriptions, Drawer, Flex, Result, Skeleton, Typography } from 'antd';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { WorkItemPredecessor } from '@sw/contracts';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { useCanWrite } from '../../shared/actor.js';
import {
  overdueText, ownerText,
  TodayOrderLink, taskParam, workItemPriorityLabel,
  type TodayOrderRef,
  type WorkItem,
  type WorkItemDetail,
} from '../today/index.js';
import { drawerWide, space } from '../../theme/tokens.js';
import { loadWorkItem } from './api.js';
import { TaskDependencyWarning } from './dependency-warning.js';
import { WorkItemEventHistory } from './event-history.js';
import { statusFeedback } from './model/task-status-flow.js';
import { TaskStatusActions } from './task-status-controls.js';
import { WorkItemStatusTag } from './task-tag.js';
import { useTaskStatusChange, type TaskStatusChange } from './use-task-status-change.js';
import './TaskDrawer.css';

const KIND_LABELS: Readonly<Record<WorkItem['kind'], string>> = {
  milestone: '里程碑',
  task: '任务',
  follow_up: '跟进项',
};

type DetailLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly detail: WorkItemDetail }
  | { readonly kind: 'error'; readonly message: string };

export type TaskDrawerProps = {
  readonly workItemId: string | null;
  readonly isOpen: boolean;
  readonly showScheduleLink?: boolean;
  readonly mode?: 'execution';
  readonly readOnly?: { readonly returnLink: ReactNode; readonly predecessorLink?: (predecessor: WorkItemPredecessor) => ReactNode };
  readonly orderLink?: (order: TodayOrderRef) => ReactNode;
  readonly onClose: () => void;
  readonly onAfterClose?: (workItemId: string) => void;
  readonly onChanged: () => void;
};

export function TaskDrawer(props: TaskDrawerProps): ReactNode {
  const data = useTaskDetail({ workItemId: props.workItemId, isOpen: props.isOpen });
  const item = data.load.kind === 'ready' ? data.load.detail.item : null;
  const isExecution = props.mode === 'execution';
  const lastOpened = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (props.isOpen) lastOpened.current = props.workItemId;
  }, [props.isOpen, props.workItemId]);
  const change = useTaskStatusChange({
    status: item?.status ?? null,
    workItemId: props.workItemId,
    onReload: data.reload,
    onChanged: props.onChanged,
  });
  return (
    <Drawer
      placement="right"
      size={`min(${drawerWide}px, 100vw)`}
      open={props.isOpen}
      onClose={props.onClose}
      title={<TaskDrawerTitle item={item} />}
      className="task-drawer"
      focusable={{ trap: true, focusTriggerAfterClose: props.onAfterClose === undefined }}
      afterOpenChange={(open) => {
        if (open || lastOpened.current === null) return;
        props.onAfterClose?.(lastOpened.current);
        lastOpened.current = null;
      }}
      footer={<Flex align="center" justify="flex-end" wrap gap={space[2]}>
        {scheduleLink(props, item)}{props.readOnly?.returnLink}<Button onClick={props.onClose}>{isExecution ? '返回清单' : '关闭'}</Button>
      </Flex>}
    >
      <DrawerBody isExecution={isExecution} load={data.load} change={change} onRetry={data.reload} isReadOnly={props.readOnly !== undefined}
        orderLink={props.orderLink} predecessorLink={props.readOnly?.predecessorLink} />
    </Drawer>
  );
}

function TaskDrawerTitle({ item }: { readonly item: WorkItem | null }): ReactNode {
  return <div className="task-drawer-heading">
    <Typography.Title level={1}>{item?.title ?? '任务详情'}</Typography.Title>
    {item === null ? null : <Flex align="center" wrap gap={space[2]}>
      <Typography.Text type="secondary">{KIND_LABELS[item.kind]}</Typography.Text>
      <WorkItemStatusTag status={item.status} />
    </Flex>}
  </div>;
}

function scheduleLink(props: TaskDrawerProps, item: WorkItem | null): ReactNode {
  if (props.showScheduleLink !== true || item === null) return null;
  const params = new URLSearchParams({ view: 'schedule', from: item.plannedEnd, drawer: taskParam(item.id) });
  return <Link to={`/progress?${params}`}>在总排期查看此任务</Link>;
}

function useTaskDetail(input: { readonly workItemId: string | null; readonly isOpen: boolean }): {
  readonly load: DetailLoad;
  readonly reload: () => void;
} {
  const [result, setResult] = useState<{ readonly id: string; readonly load: DetailLoad } | null>(null);
  const [reload, setReload] = useState(0);
  const { workItemId, isOpen } = input;
  useEffect(() => {
    if (!isOpen || workItemId === null) return;
    let isActive = true;
    setResult((current) => current?.id === workItemId && current.load.kind === 'ready'
      ? current : { id: workItemId, load: { kind: 'loading' } });
    void loadWorkItem(workItemId)
      .then((detail) => {
        if (isActive) setResult({ id: workItemId, load: { kind: 'ready', detail } });
      })
      .catch((error: unknown) => {
        if (!isActive) return;
        const failure = readFailureOf(error);
        if (failure === null) return;
        setResult({ id: workItemId, load: { kind: 'error', message: failureText(failure) } });
      });
    return () => { isActive = false; };
  }, [workItemId, isOpen, reload]);
  return { load: result !== null && result.id === workItemId ? result.load : { kind: 'loading' }, reload: () => setReload((value) => value + 1) };
}

type TaskDetailOptions = {
  readonly isReadOnly: boolean;
  readonly isExecution: boolean;
  readonly orderLink: TaskDrawerProps['orderLink'];
  readonly predecessorLink: NonNullable<TaskDrawerProps['readOnly']>['predecessorLink'];
};

function DrawerBody(props: TaskDetailOptions & { readonly load: DetailLoad; readonly change: TaskStatusChange; readonly onRetry: () => void }): ReactNode {
  if (props.load.kind === 'loading') return <Skeleton active paragraph={{ rows: 6 }} />;
  if (props.load.kind === 'error') return <Result status="error" title="任务没有读出来" subTitle={props.load.message} extra={<Button type="primary" onClick={props.onRetry}>重试</Button>} />;
  return <TaskDetail {...props} detail={props.load.detail} />;
}

function TaskDetail({ detail, change, isReadOnly, isExecution, orderLink, predecessorLink }: TaskDetailOptions & { readonly detail: WorkItemDetail; readonly change: TaskStatusChange }): ReactNode {
  const feedback = statusFeedback(change.flow);
  return (
    <div className="task-drawer-body">
      <TaskFacts item={detail.item} orderLink={orderLink} isExecution={isExecution} />
      <TaskDependencyWarning detail={detail} predecessorLink={predecessorLink} />
      {feedback === null || isReadOnly ? null : <Alert type={feedback.tone} showIcon title={feedback.text}
        role={feedback.tone === 'success' ? 'status' : 'alert'} />}
      {isReadOnly ? null : <TaskStatusActions status={detail.item.status} change={change} isExecution={isExecution} />}
      <WorkItemEventHistory events={detail.events} />
    </div>
  );
}

function TaskFacts({ item, orderLink, isExecution }: {
  readonly item: WorkItem;
  readonly orderLink: TaskDrawerProps['orderLink'];
  readonly isExecution: boolean;
}): ReactNode {
  const canReview = useCanWrite('master.review');
  const factory = item.factoryName?.trim() || (canReview && (item.orderLine !== null || item.counterpartyRole === 'factory')
    ? <Link to="/master?tab=aliases">去主数据关联工厂</Link> : null);
  return <Card size="small" variant="borderless" className="task-drawer-summary">
    <Flex wrap align="baseline" gap={space[2]} className="task-drawer-dates">
      <TaskDates item={item} isExecution={isExecution} />
    </Flex>
    <LinkedOrder item={item} orderLink={orderLink} />
    <Descriptions size="small" column={{ xs: 1, sm: 2 }} colon={false} className="task-drawer-facts" items={[
      { key: 'owner', label: '负责人', children: ownerText(item) },
      ...(isExecution ? [{ key: 'priority', label: '优先级', children: workItemPriorityLabel(item.priority) }] : []),
      ...(item.supplierName?.trim() ? [{ key: 'supplier', label: '供应商', children: item.supplierName }] : []),
      ...(factory === null ? [] : [{ key: 'factory', label: '工厂', children: factory }]),
    ]} />
  </Card>;
}

function TaskDates({ item, isExecution }: { readonly item: WorkItem; readonly isExecution: boolean }) {
  if (isExecution) return <TaskDue item={item} />;
  return item.plannedStart === item.plannedEnd
    ? <span>计划日期 <time dateTime={item.plannedEnd}>{item.plannedEnd}</time></span> : <>
      <span>计划开始 <time dateTime={item.plannedStart}>{item.plannedStart}</time></span>
      <span>计划完成 <time dateTime={item.plannedEnd}>{item.plannedEnd}</time></span>
    </>;
}

function TaskDue({ item }: { readonly item: WorkItem }) {
  const overdue = overdueText(item);
  return <>
    <span>计划完成 <time dateTime={item.plannedEnd}>{item.plannedEnd}</time></span>
    {overdue === null ? null : <Typography.Text type="danger" strong>{overdue}</Typography.Text>}
    {item.plannedStart === item.plannedEnd ? null : <span>计划开始 <time dateTime={item.plannedStart}>{item.plannedStart}</time></span>}
  </>;
}

function LinkedOrder({ item, orderLink }: { readonly item: WorkItem; readonly orderLink: TaskDrawerProps['orderLink'] }): ReactNode {
  if (item.orderLine === null) return null;
  const order = { lineId: item.orderLine.id, ...(item.batch === null ? {} : { batchId: item.batch.id }) };
  const label = [item.orderLine.poRaw, item.orderLine.nameRaw, item.batch === null ? null : `第 ${item.batch.seq} 批`].filter(Boolean).join(' · ');
  return (
    <Flex align="center" gap={space[2]} wrap className="task-drawer-order">
      <Typography.Text strong>关联订单行</Typography.Text>
      {label === '' ? null : <span>{label}</span>}
      {orderLink === undefined ? <TodayOrderLink order={order}>打开订单行</TodayOrderLink> : orderLink(order)}
    </Flex>
  );
}
