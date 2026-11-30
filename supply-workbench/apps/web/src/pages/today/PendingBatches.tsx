import { useEffect, useRef, useState } from 'react';
import { TodayOrderLink, type PlanRow } from '../../features/today/index.js';
import { Button, Flex, Pagination, Typography } from 'antd';
import { HintBatchResultSchema, type TodayResponse } from '@sw/contracts';
import { useCanWrite } from '../../shared/actor.js';
import { apiErrorMessage, apiSend } from '../../shared/api/client.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { MissingValue, StatusTag } from '../../shared/ui/widgets.js';
import { space } from '../../theme/tokens.js';
import { restoreWorkspaceLinkFocus, workspaceRowId } from './today-focus.js';

type PendingBatch = NonNullable<TodayResponse['pendingBatch']>[number];
import { ACTION_PAGE_SIZE } from './action-query.js';
import { PLAN_TASK_TARGET } from './TodayAgenda.js';

const PAGE_SIZE = ACTION_PAGE_SIZE;
export const PENDING_BATCH_TARGET = 'today-pending-batches';
const jumpTarget = { id: PENDING_BATCH_TARGET, className: 'today-jump-target', tabIndex: -1 };

const missingLabels = {
  quantity: '计划数量',
  unit: '计划单位',
  receiver: '收货方',
} satisfies Record<PendingBatch['missingFields'][number], string>;

type PendingBatchesProps = {
  readonly rows: readonly PendingBatch[];
  readonly tasks: readonly PlanRow[];
  readonly taskFocusId: string | null;
  readonly focusId: string | null;
  readonly canFocus: boolean;
  readonly onChanged: (() => Promise<boolean>) | undefined;
};

export function usePendingBatches({ rows, tasks, taskFocusId, focusId, canFocus, onChanged }: PendingBatchesProps) {
  const canWrite = useCanWrite('lines.write');
  const [posting, setPosting] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const page = useInternalPage({ rows, tasks, taskFocusId, focusId });

  async function create(orderLineId: string) {
    if (onChanged === undefined) return;
    setPosting(orderLineId);
    setNotice('');
    try {
      const message = await createFirstBatch(orderLineId);
      const isRefreshed = await onChanged();
      setNotice(isRefreshed ? message : `${message}。今日清单未刷新，可打开订单核对。`);
    } catch (error) {
      setNotice(apiErrorMessage(error) ?? '暂时无法生成首批次。请重试或打开订单核对。');
    } finally {
      setPosting(null);
    }
  }

  return {
    ...page, focusId, canFocus, notice, posting,
    onCreate: canWrite && onChanged !== undefined ? create : undefined,
  };
}

function useInternalPage({ rows, tasks, taskFocusId, focusId }: Pick<PendingBatchesProps, 'rows' | 'tasks' | 'taskFocusId' | 'focusId'>) {
  const total = tasks.length + rows.length;
  const pendingIndex = rows.findIndex((row) => row.orderLineId === focusId);
  const focusIndex = pendingIndex === -1 ? tasks.findIndex((task) => task.id === taskFocusId) : tasks.length + pendingIndex;
  const [selection, setSelection] = useState({ page: 1, focusIndex: -1 });
  const targetPage = focusIndex >= 0 && selection.focusIndex !== focusIndex ? pageAt(focusIndex) : selection.page;
  const currentPage = total === 0 ? selection.page : Math.min(targetPage, pageAt(total - 1));
  if (currentPage !== selection.page || selection.focusIndex !== focusIndex) setSelection({ page: currentPage, focusIndex });
  const setPage = (page: number) => setSelection((current) => current.page === page && current.focusIndex === focusIndex ? current : { page, focusIndex });
  const start = (currentPage - 1) * PAGE_SIZE;
  const end = start + PAGE_SIZE;
  const pendingStart = Math.max(0, start - tasks.length);

  function showSection(id: string): boolean {
    const firstIndex = id === PLAN_TASK_TARGET && tasks.length > 0 ? 0
      : id === PENDING_BATCH_TARGET && rows.length > 0 ? tasks.length : undefined;
    if (firstIndex === undefined) return false;
    setPage(pageAt(firstIndex));
    return true;
  }

  return {
    rows: rows.slice(pendingStart, Math.max(0, end - tasks.length)), tasks: tasks.slice(start, end),
    total, pendingCount: rows.length, currentPage, setPage, showSection,
  };
}

function pageAt(index: number): number {
  return Math.floor(index / PAGE_SIZE) + 1;
}

type PendingBatchView = ReturnType<typeof usePendingBatches>;

export function pendingBatchRowId(orderLineId: string): string {
  return `pending:${orderLineId}`;
}

export function pendingBatchCards(view: PendingBatchView, focus: string | null) {
  return view.rows.map((row, index) => {
    const id = pendingBatchRowId(row.orderLineId);
    return (
      <li key={id} className="today-jump-target" {...(index === 0 ? jumpTarget : {})}>
        <article className="workbench-surface today-row today-work-card today-batch-card" data-current={focus === id || undefined}>
          <PendingBatchItem row={row} view={view} />
        </article>
      </li>
    );
  });
}

export function InternalWorkPagination({ view }: { readonly view: PendingBatchView }) {
  if (view.total <= PAGE_SIZE) return null;
  return (
    <nav aria-label="内部待办分页" style={{ marginTop: space[2] }}>
      <Pagination align="end" current={view.currentPage} pageSize={PAGE_SIZE} total={view.total} onChange={view.setPage}
        size="small" showSizeChanger={false} />
    </nav>
  );
}

async function createFirstBatch(orderLineId: string): Promise<string> {
  const result = await apiSend({
    path: '/api/v1/lines/bulk/hint-batches',
    method: 'POST',
    body: { lineIds: [orderLineId], includeCompleted: false, source: 'today' },
    schema: HintBatchResultSchema,
  });
  return result.created > 0 ? '已生成首批次' : result.skipped[0]?.reason ?? '请在订单详情核对';
}

function PendingBatchItem({ row, view }: {
  readonly row: PendingBatch;
  readonly view: PendingBatchView;
}) {
  const { focusId, canFocus, posting, onCreate } = view;
  const shouldFocus = canFocus && row.orderLineId === focusId;
  const orderLink = useRef<HTMLAnchorElement>(null);
  const restoredFocus = useRef(false);
  useEffect(() => {
    if (!shouldFocus || restoredFocus.current) return;
    restoredFocus.current = true;
    restoreWorkspaceLinkFocus(orderLink.current);
  }, [shouldFocus]);
  const canCreate = row.action === 'create' && onCreate !== undefined;
  const actions = (
    <Flex className="today-touch today-row-actions" align="center" gap={space[0]} wrap>
      {canCreate ? (
        <Button className="today-action-primary" color="default" variant="outlined"
          loading={posting === row.orderLineId} disabled={posting !== null} onClick={() => { void onCreate(row.orderLineId); }}>
          生成首批次
        </Button>
      ) : null}
      <TodayOrderLink id={workspaceRowId(pendingBatchRowId(row.orderLineId))} order={{ lineId: row.orderLineId }} isPending focusRef={orderLink} primary={!canCreate}>查看订单</TodayOrderLink>
    </Flex>
  );
  return <div className="today-row-layout">
    <PendingFacts row={row} />
    <div className="today-row-details today-row-quantities">
      <Typography.Text>订单数量 {row.qtyOrdered === null ? <MissingValue reason="not_provided" /> : formatQuantity(row.qtyOrdered)}{row.unit === null ? '' : ` ${row.unit}`}</Typography.Text>
    </div>
    {actions}
  </div>;
}

function PendingFacts({ row }: { readonly row: PendingBatch }) {
  const step = nextStep(row);
  return <div className="today-row-facts">
    <div className="today-row-line today-batch-title">
      <StatusTag status="no_batch" label="待建批次" />
      <Typography.Title level={3} className="today-row-title">{row.nameRaw || '品名未填写'}</Typography.Title>
    </div>
    <Typography.Text className="today-row-meta" type="secondary">{row.poRaw || <MissingValue reason="not_provided" />}</Typography.Text>
    {step === '' ? null : <Typography.Text className="today-row-reason">{step}</Typography.Text>}
  </div>;
}

function nextStep(row: PendingBatch) {
  if (row.missingFields.length > 0) return `待补${row.missingFields.map((field) => missingLabels[field]).join('、')}`;
  return row.action === 'detail' ? '在订单详情确认收货方' : '';
}
