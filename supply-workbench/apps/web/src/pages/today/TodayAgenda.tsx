import { useEffect, useRef } from 'react';
import { Button, Flex, Typography } from 'antd';
import { TodayReceiptButton, type BoardRow, type PlanRow, type ReceiptWork } from '../../features/today/index.js';
import { space } from '../../theme/tokens.js';
import { restoreWorkspaceLinkFocus, workspaceRowId } from './today-focus.js';

export const PLAN_TASK_TARGET = 'today-plan-tasks';

export type { ReceiptWork } from '../../features/today/index.js';

export function arrivalWork(memos: readonly ReceiptWork[], rows: readonly BoardRow[]) {
  const byBatch = new Map(memos.filter((memo) => memo.status !== 'in_transit').map((memo) => ['batch:' + memo.batchId, memo]));
  const byActionId = new Map<string, ReceiptWork>();
  for (const row of rows) {
    const memo = byBatch.get(row.id);
    if (memo === undefined) continue;
    byActionId.set(row.id, memo);
  }
  return byActionId;
}

export function planTaskCards({ tasks, focus, onOpen }: {
  readonly tasks: readonly PlanRow[];
  readonly focus: string | null;
  readonly onOpen: (id: string) => void;
}) {
  return tasks.map((task, index) => <li key={task.id} {...(index === 0 ? { id: PLAN_TASK_TARGET, className: 'today-jump-target', tabIndex: -1 } : {})}>
    <article className="workbench-surface today-row today-work-card today-plan-card" data-current={focus === task.id || undefined}>
      <Flex className="today-touch today-plan-summary" vertical align="start" gap={space[0]}>
        <Flex vertical align="start" gap={space[0]}>
          <Typography.Text type="secondary">排期任务</Typography.Text>
          <Button id={workspaceRowId(task.id)} className="today-jump-target" type="link" onClick={() => onOpen(task.id)} style={{ padding: 0, height: 'auto', maxWidth: '100%', whiteSpace: 'normal', textAlign: 'start' }}>
            {task.title}
          </Button>
        </Flex>
        <Typography.Text type="secondary">{task.meta}</Typography.Text>
        <span>{task.tags.filter(({ key }) => key === 'due' || key === 'status').map(({ label }) => label).join(' · ')}</span>
      </Flex>
    </article>
  </li>);
}

export function ReceiptAction({ memo, isFocused, onOpen }: { readonly memo: ReceiptWork; readonly isFocused: boolean; readonly onOpen: () => void }) {
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (isFocused) restoreWorkspaceLinkFocus(button.current); }, [isFocused]);
  return <TodayReceiptButton memo={memo} focusRef={button} onOpen={onOpen} />;
}
