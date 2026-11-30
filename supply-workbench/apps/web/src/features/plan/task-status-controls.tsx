import { Button, Flex, Space, Typography } from 'antd';
import { useId, useRef, type ReactNode } from 'react';
import { useCanWrite } from '../../shared/actor.js';
import { space } from '../../theme/tokens.js';
import { canSetStatus, type WorkItemStatus } from '../today/index.js';
import { confirmText, isStatusLocked, type StatusStep } from './model/task-status-flow.js';
import type { TaskStatusChange } from './use-task-status-change.js';

const STATUS_ACTIONS = [
  { target: 'in_progress', label: '开始任务' },
  { target: 'done', label: '标记完成' },
  { target: 'blocked', label: '标记阻塞' },
  { target: 'cancelled', label: '取消任务' },
] satisfies readonly { readonly target: WorkItemStatus; readonly label: string }[];

export function TaskStatusActions({ status, isExecution = false, change: { flow, request, cancel, commit } }: {
  readonly status: WorkItemStatus;
  readonly isExecution?: boolean;
  readonly change: TaskStatusChange;
}): ReactNode {
  const canRecord = useCanWrite('records.write');
  const group = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const actions = STATUS_ACTIONS.filter(({ target }) => canSetStatus(status, target));
  if (!canRecord || actions.length === 0) return null;
  const isLocked = isStatusLocked(flow);
  return <div ref={group} role="group" aria-label="任务操作" tabIndex={-1} className="task-drawer-actions">
    {isExecution ? <Typography.Title level={2} className="task-drawer-action-title">处理任务</Typography.Title> : null}
    <Space wrap>
      {actions.map(({ target, label }, index) => <Button key={target}
        danger={target === 'cancelled'}
        type={index === 0 && target !== 'cancelled' ? 'primary' : 'default'}
        loading={flow.kind === 'submitting' && flow.to === target}
        disabled={isLocked}
        onClick={(event) => {
          trigger.current = event.currentTarget;
          request(target);
        }}>
        {statusActionLabel(status, { target, label })}
      </Button>)}
      {flow.kind !== 'submitting' ? null : <Typography.Text type="secondary">保存中</Typography.Text>}
    </Space>
    {flow.kind !== 'confirming' ? null : <StatusConfirmation step={flow} actionLabel={isExecution ? actions.find(({ target }) => target === flow.to)?.label : undefined}
      onCancel={() => {
        cancel();
        requestAnimationFrame(() => trigger.current?.focus());
      }}
      onCommit={() => {
        group.current?.focus();
        commit();
      }} />}
  </div>;
}

function statusActionLabel(status: WorkItemStatus, { target, label }: { readonly target: WorkItemStatus; readonly label: string }): string {
  return target === 'in_progress' && status === 'blocked' ? '恢复任务' : label;
}

function StatusConfirmation({ step, actionLabel, onCancel, onCommit }: {
  readonly step: StatusStep; readonly actionLabel: string | undefined; readonly onCancel: () => void; readonly onCommit: () => void;
}): ReactNode {
  const confirmationId = useId();
  const label = actionLabel === undefined ? '确认更改' : '确认' + statusActionLabel(step.from, { target: step.to, label: actionLabel });
  return <Flex justify="space-between" align="center" wrap gap={space[2]}>
    <Typography.Text id={confirmationId}>{confirmText(step)}</Typography.Text>
    <Space wrap>
      <Button autoFocus aria-describedby={confirmationId} onClick={onCancel}>先不改</Button>
      <Button type="primary" danger={actionLabel !== undefined && step.to === 'cancelled'} aria-describedby={confirmationId} onClick={onCommit}>{label}</Button>
    </Space>
  </Flex>;
}
