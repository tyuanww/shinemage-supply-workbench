import { Alert, Button, Drawer, Select, Skeleton, Table } from 'antd';
import { LOW_SAMPLE_THRESHOLD, parseLocalDate, type LocalDate } from '@sw/domain';
import { useEffect, useId, useState } from 'react';
import { createPath, Link, useLocation } from 'react-router';
import { EM_DASH, PERFORMANCE_DETAIL_PAGE_PARAM, PERFORMANCE_LANE_LABEL, ratioText, type DashboardLane, type SupplierInput, type SupplierTableRow } from '../../features/performance/index.js';
import { fetchSupplierWeek } from '../../shared/api/catalog.js';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { useDetailFocusLinks, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { Sparkline } from '../../shared/ui/analytics.js';
import { drawerWide } from '../../theme/tokens.js';
import { usePerformancePagination } from './performance-pagination.js';

type Week = SupplierInput['weekly'][number];
type BatchResult = NonNullable<Awaited<ReturnType<typeof fetchSupplierWeek>>['detail']>[number];
type Detail = { readonly kind: 'loading' } | { readonly kind: 'error'; readonly message: string } | { readonly kind: 'ready'; readonly rows: readonly BatchResult[] };

export function SupplierTrend({ supplier, rows, onSupplier, onWeek }: {
  readonly supplier: SupplierInput;
  readonly rows: readonly SupplierTableRow[];
  readonly onSupplier: (id: string) => void;
  readonly onWeek: (start: LocalDate) => void;
}) {
  const title = useId();
  const supplierId = useId();
  const plotValues = supplier.weekly.map(plotRate);
  return <section className="workbench-surface dashboard-performance-panel dashboard-supplier-trend" aria-labelledby={title}>
    <header className="dashboard-panel-heading dashboard-performance-heading">
      <h2 id={title}>近 8 周准时率</h2>
      <p>按统计结束日所在周向前计算</p>
    </header>
    <div className="dashboard-supplier-control">
      <label htmlFor={supplierId}>趋势主体</label>
      <Select<string> id={supplierId} value={supplier.partyId} showSearch={{ optionFilterProp: 'label' }}
        options={rows.map(({ partyId, name }) => ({ value: partyId, label: name }))} onChange={onSupplier} />
    </div>
    {plotValues.some((item) => item !== null) ? <figure className="dashboard-supplier-chart">
      <figcaption>按首次确认日归周 · 0% 至 100%</figcaption>
      <Sparkline ariaLabel="供应商逐周准时率" values={plotValues} labels={supplier.weekly.map(weekCaption)} />
    </figure> : null}
    <div className="dashboard-supplier-week-label"><span>周一</span><span>准时／样本批次</span></div>
    <ol className="dashboard-supplier-weeks" aria-label="每周准时率与批次样本">
      {supplier.weekly.map((week) => {
        const parsed = parseLocalDate(week.weekStart);
        return <li key={week.weekStart}>
          <time dateTime={week.weekStart}>{week.weekStart}</time>
          {week.n === 0 || !parsed.ok ? <span className="dashboard-performance-muted">{weekCaption(week)}</span>
            : <button type="button" className="dashboard-performance-link" id={supplierWeekTriggerId(week.weekStart)}
              aria-haspopup="dialog" aria-label={`${week.weekStart} 周样本，${weekCaption(week)}`}
              onClick={() => onWeek(parsed.value)}>{weekCaption(week)}</button>}
        </li>;
      })}
    </ol>
  </section>;
}

export function supplierWeekTriggerId(start: string) {
  return `supplier-week:${start}`;
}

function plotRate(week: Week): number | null {
  return week.n < LOW_SAMPLE_THRESHOLD ? null : week.rate;
}

function weekCaption(week: Week): string {
  if (week.n === 0) return '无样本';
  if (week.rate === null) return `样本 ${week.n} 批`;
  const ratio = `${Math.round(week.rate * week.n)}/${week.n} 批`;
  return `${week.n < LOW_SAMPLE_THRESHOLD ? '样本少' : ratioText(week.rate)} · ${ratio}`;
}

export function SupplierBatchDrawer({ supplier, lane, from, to, isWeek, onClose }: {
  readonly supplier: SupplierTableRow;
  readonly lane: DashboardLane;
  readonly from: LocalDate;
  readonly to: LocalDate;
  readonly isWeek: boolean;
  readonly onClose: () => void;
}) {
  const { detail, retry } = useSupplierBatches({ partyId: supplier.partyId, lane, from, to });
  const [isShown, setShown] = useState(false);
  const sourcePath = createPath(useLocation());
  const focusLink = useDetailFocusLinks();
  useDetailReturnFocus(isShown && detail.kind !== 'loading', { allowContainerFocus: true });

  return <Drawer open title={`${supplier.name} · ${isWeek ? '周样本' : '期间样本'}`} onClose={onClose}
    size={`min(${drawerWide}px, 100vw)`} afterOpenChange={setShown} focusable={{ trap: true, focusTriggerAfterClose: false }}
    extra={<Link to={supplier.href} {...focusLink(sourcePath, 'supplier-profile')}>查看主体档案</Link>}>
    <p className="dashboard-performance-muted">{PERFORMANCE_LANE_LABEL[lane]} · {from} 至 {to}</p>
    {isWeek ? null : <SupplierFigures supplier={supplier} />}
    <p className="dashboard-performance-muted">准时批已收货，且最后一次实收不晚于首次确认日。样本包含应到且已有履约结论的批次。</p>
    <WeekTable detail={detail} onRetry={retry} />
  </Drawer>;
}

function useSupplierBatches({ partyId, lane, from, to }: Pick<Parameters<typeof SupplierBatchDrawer>[0], 'lane' | 'from' | 'to'> & {
  readonly partyId: string;
}) {
  const [detail, setDetail] = useState<Detail>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ from, to, partyId });
    if (lane !== 'all') params.set('lane', lane);
    void fetchSupplierWeek(params, controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setDetail(value.detail === undefined
          ? { kind: 'error', message: '没有可用的批次明细。' }
          : { kind: 'ready', rows: value.detail });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const failure = readFailureOf(error);
        setDetail({ kind: 'error', message: failure === null ? '请检查连接后重试。' : failureText(failure) });
      },
    );
    return () => controller.abort();
  }, [partyId, from, to, lane, revision]);
  return { detail, retry() { setDetail({ kind: 'loading' }); setRevision((value) => value + 1); } };
}

const FIGURE_LABEL = {
  dueBatches: '期间应到批次',
  onTime: '期间准时率',
  averageDelayDays: '期间平均延迟',
  overdueNow: '当前逾期批次',
  dateChanges: '期间改期次数',
  noteReturnDays: '期间送货单回传',
  openExceptions: '当前开放异常',
} satisfies Record<SupplierTableRow['cells'][number]['key'], string>;

function SupplierFigures({ supplier }: { readonly supplier: SupplierTableRow }) {
  return <dl className="dashboard-performance-figures">
    {supplier.cells.map(({ key, text, tone }) => <div key={key}>
      <dt>{FIGURE_LABEL[key]}</dt>
      <dd>{text}{tone !== 'missing' && (key === 'averageDelayDays' || key === 'noteReturnDays') ? ' 天' : ''}</dd>
    </div>)}
  </dl>;
}

function WeekTable({ detail, onRetry }: { readonly detail: Detail; readonly onRetry: () => void }) {
  const sourcePath = createPath(useLocation());
  const focusLink = useDetailFocusLinks();
  const pagination = usePerformancePagination({ total: detail.kind === 'ready' ? detail.rows.length : 0,
    pageSize: 15, parameter: PERFORMANCE_DETAIL_PAGE_PARAM });
  if (detail.kind === 'loading') return <div role="status" aria-label="正在读取供应商样本"><Skeleton active /></div>;
  if (detail.kind === 'error') return <Alert type="error" showIcon title={detail.message} action={<Button onClick={onRetry}>重试</Button>} />;
  return <div role="region" aria-label="供应商样本批次" tabIndex={0} className="dashboard-performance-scroll">
    <Table<BatchResult> className="dashboard-performance-table" size="small" rowKey="batchId" dataSource={detail.rows}
      pagination={pagination}
      locale={{ emptyText: '所选周期没有可核对的到货批次' }} columns={[
      { title: '采购单与批次', rowScope: 'row', render: (_, row) => <>
        {row.orderLineId === null ? row.poRaw ?? EM_DASH : <Link to={batchPath(row.orderLineId, row.batchId)} {...focusLink(sourcePath, `supplier-batch:${row.batchId}`)}>
          {row.poRaw ?? '打开订单'}
        </Link>}
        <span className="dashboard-performance-item-hint">{row.nameRaw ?? EM_DASH} · 批次 {row.batchId}</span>
      </> },
      { title: '首次确认日', dataIndex: 'firstConfirmedDate', render: (date: string | null) => date ?? EM_DASH },
      { title: '最后实收日', dataIndex: 'lastReceivedOn', render: (date: string | null) => date ?? EM_DASH },
      { title: '结论', dataIndex: 'onTime', render: (onTime: boolean) => onTime ? '准时' : '未按期' },
    ]} />
  </div>;
}

function batchPath(lineId: string, batchId: string) {
  return `/lines/${encodeURIComponent(lineId)}?${new URLSearchParams({ focusBatch: batchId })}`;
}
