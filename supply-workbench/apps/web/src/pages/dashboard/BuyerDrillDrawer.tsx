import { Alert, Button, Drawer, Skeleton, Table } from 'antd';
import type { BuyerDrillView } from '@sw/contracts';
import type { LocalDate } from '@sw/domain';
import { useEffect, useState } from 'react';
import { createPath, Link, useLocation } from 'react-router';
import { EM_DASH, loadBuyerDrill, PERFORMANCE_DETAIL_PAGE_PARAM, PERFORMANCE_LANE_LABEL, type BuyerDrillSelection } from '../../features/performance/index.js';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { useDetailFocusLinks, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { drawerWide } from '../../theme/tokens.js';
import { usePerformancePagination } from './performance-pagination.js';

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly message: string }
  | { readonly kind: 'ready'; readonly data: BuyerDrillView };

type OverdueBatch = Extract<BuyerDrillView, { kind: 'overdue' }>['items'][number];
type UnassignedException = Extract<BuyerDrillView, { kind: 'unassigned-exceptions' }>['items'][number];

export function BuyerDrillDrawer({ selection, today, onClose }: {
  readonly selection: BuyerDrillSelection;
  readonly today: LocalDate;
  readonly onClose: () => void;
}) {
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [isShown, setShown] = useState(false);
  useDetailReturnFocus(isShown && load.kind === 'ready', { allowContainerFocus: true });

  useEffect(() => {
    const request = new AbortController();
    void loadBuyerDrill({ selection, signal: request.signal }).then(
      (data) => { if (!request.signal.aborted) setLoad({ kind: 'ready', data }); },
      (error: unknown) => {
        if (request.signal.aborted) return;
        const failure = readFailureOf(error);
        setLoad({ kind: 'error', message: failure === null ? '明细没有载入' : failureText(failure) });
      },
    );
    return () => request.abort();
  }, [selection, revision]);

  const title = selection.kind === 'overdue' ? `${selection.buyerName} · 逾期批次` : '未归属开放异常';
  const lane = selection.kind === 'overdue' ? selection.lane : 'all';
  return (
    <Drawer open title={title} size={`min(${drawerWide}px, 100vw)`} focusable={{ trap: true, focusTriggerAfterClose: false }}
      onClose={onClose} afterOpenChange={setShown}>
      <p className="dashboard-performance-muted">{PERFORMANCE_LANE_LABEL[lane]} · 截至 {today}</p>
      {load.kind === 'loading' ? <div role="status" aria-label="正在读取采购负荷明细"><Skeleton active /></div> :
        load.kind === 'error' ? <Alert type="error" showIcon title={load.message} action={<Button onClick={() => {
          setLoad({ kind: 'loading' });
          setRevision((value) => value + 1);
        }}>重试</Button>} /> :
          <DrillTable data={load.data} />}
    </Drawer>
  );
}

function DrillTable({ data }: { readonly data: BuyerDrillView }) {
  const pagination = usePerformancePagination({ total: data.items.length, pageSize: 15, parameter: PERFORMANCE_DETAIL_PAGE_PARAM });
  const isOverdue = data.kind === 'overdue';
  return <>
    <p className="dashboard-performance-muted">共 {data.items.length} {isOverdue ? '批' : '条'}</p>
    <div role="region" aria-label={isOverdue ? '逾期批次清单' : '未归属开放异常清单'} tabIndex={0} className="dashboard-performance-scroll">
      {isOverdue ? <Table<OverdueBatch> className="dashboard-performance-table" size="small" rowKey="id" dataSource={data.items}
        pagination={pagination} locale={{ emptyText: '当前没有逾期批次' }} columns={[
          { title: '采购单与批次', rowScope: 'row', render: (_, row) => <OrderCell lineId={row.orderLineId}
            batchId={row.id} rowId={row.id} po={row.poRaw} name={row.nameRaw} /> },
          { title: '确认到货日', dataIndex: 'confirmedOn', render: (date: LocalDate | null) => date ?? EM_DASH },
        ]} /> : <Table<UnassignedException> className="dashboard-performance-table" size="small" rowKey="id" dataSource={data.items}
        pagination={pagination} locale={{ emptyText: '当前没有未归属开放异常' }} columns={[
          { title: '采购单与批次', rowScope: 'row', render: (_, row) => <OrderCell lineId={row.orderLineId}
            batchId={row.batchId} rowId={row.id} po={row.poRaw} name={row.nameRaw} /> },
          { title: '异常记录', dataIndex: 'note' },
        ]} />}
    </div>
  </>;
}

function OrderCell({ lineId, batchId, rowId, po, name }: {
  readonly lineId: string | null; readonly batchId: string | null; readonly rowId: string;
  readonly po: string | null; readonly name: string | null;
}) {
  const sourcePath = createPath(useLocation());
  const focusLink = useDetailFocusLinks();
  const query = batchId === null ? '' : `?${new URLSearchParams({ focusBatch: batchId })}`;
  return <>
    {lineId === null ? po ?? EM_DASH : <Link to={`/lines/${encodeURIComponent(lineId)}${query}`}
      {...focusLink(sourcePath, `buyer-drill:${rowId}`)}>{po ?? '打开订单'}</Link>}
    <span className="dashboard-performance-item-hint">{name ?? EM_DASH}{batchId === null ? null : ` · 批次 ${batchId}`}</span>
  </>;
}
