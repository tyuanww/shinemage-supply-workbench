import { Table, type TableColumnType } from 'antd';
import { useEffect, useId, useRef, type ComponentProps, type ReactNode } from 'react';
import { createPath, Link, useLocation, useSearchParams } from 'react-router';
import { addDays, type LocalDate } from '@sw/domain';
import {
  EM_DASH,
  readSupplierSelection,
  supplierSelectionParams,
  supplierView,
  type DashboardLoad,
  type DashboardQuery,
  type SupplierColumnKey,
  type SupplierInput,
  type SupplierTableRow,
} from '../../features/performance/index.js';
import { useDetailFocusLinks, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { useShellViewport } from '../../features/shell/index.js';
import { SupplierBatchDrawer, SupplierTrend, supplierWeekTriggerId } from './SupplierTrend.js';
import { supplierOverduePath } from './coordination-links.js';
import { usePerformancePagination } from './performance-pagination.js';
import './dashboard-performance.css';

type SupplierLoad = Extract<DashboardLoad, { view: 'suppliers' }>;

const COLUMN_LABEL = {
  dueBatches: '应到批次',
  onTime: '准时率（准时／样本）',
  overdueNow: '当前逾期',
  openExceptions: '当前开放异常',
} satisfies Partial<Record<SupplierColumnKey, string>>;

export function SupplierPanel({ data, query, today }: {
  readonly data: SupplierLoad;
  readonly query: DashboardQuery;
  readonly today: LocalDate;
}) {
  const rows = supplierView({ rows: data.suppliers });
  const { selection, heading, choose, closeDetail } = useSupplierSelection();
  const chosen = data.suppliers.find(({ partyId }) => partyId === selection?.partyId);
  const trend = chosen ?? data.suppliers.find(({ partyId }) => partyId === rows[0]?.partyId);
  const drawer = supplierSample({
    selection, chosen, query, row: rows.find(({ partyId }) => partyId === selection?.partyId),
  });
  const isMissing = selection?.detail != null && drawer === null;
  const titleId = useId();

  return (
    <div className="dashboard-split" data-split={trend !== undefined}>
      <section className="workbench-surface dashboard-performance-panel" aria-labelledby={titleId}>
        <header className="dashboard-panel-heading dashboard-performance-heading">
          <h2 id={titleId} ref={heading} tabIndex={-1}>供应商交付</h2>
          <p>{rows.length} 家主体 · 当前风险截至 {today}</p>
        </header>
        <SupplierTable rows={rows} query={query} suppliers={data.suppliers} onSelect={(partyId) => choose(partyId, { kind: 'period' })} />
        <SupplierUnassigned counts={data.supplierUnassigned} />
        {isMissing ? <p className="dashboard-performance-note" role="status">
          原主体或样本周已不在当前查询范围。 <button type="button" className="dashboard-performance-link" onClick={closeDetail}>关闭提示</button>
        </p> : null}
      </section>
      {trend === undefined ? null : <SupplierTrend supplier={trend} rows={rows}
        onSupplier={(partyId) => choose(partyId, null)}
        onWeek={(start) => choose(trend.partyId, { kind: 'week', start })} />}
      {drawer === null ? null : <SupplierBatchDrawer key={JSON.stringify([drawer.supplier.partyId, drawer.lane, drawer.from, drawer.to, drawer.isWeek])} {...drawer} onClose={closeDetail} />}
    </div>
  );
}

function useSupplierSelection() {
  const [params, setParams] = useSearchParams();
  const selection = readSupplierSelection(params);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<string | null>(null);
  const detailValue = params.get('supplierSample');

  useEffect(() => {
    if (detailValue !== null || returnFocus.current === null) return;
    const id = returnFocus.current;
    returnFocus.current = null;
    const frame = window.requestAnimationFrame(() => (document.getElementById(id) ?? heading.current)?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [detailValue]);

  function choose(partyId: string, detail: NonNullable<typeof selection>['detail']) {
    setParams((previous) => supplierSelectionParams(previous, { partyId, detail }), { replace: true, preventScrollReset: true });
  }

  return { selection, heading, choose, closeDetail() {
    if (selection === null || selection.detail === null) return;
    const { partyId, detail } = selection;
    returnFocus.current = detail.kind === 'period' ? supplierTriggerId(partyId) : supplierWeekTriggerId(detail.start);
    choose(partyId, null);
  } };
}

function supplierSample({ selection, chosen, query, row }: {
  readonly selection: ReturnType<typeof readSupplierSelection>;
  readonly chosen: SupplierInput | undefined;
  readonly query: DashboardQuery;
  readonly row: SupplierTableRow | undefined;
}): Omit<ComponentProps<typeof SupplierBatchDrawer>, 'onClose'> | null {
  if (selection?.detail == null || chosen === undefined || row === undefined) return null;
  const { lane, from, to } = query;
  if (selection.detail.kind === 'period') return { supplier: row, lane, from, to, isWeek: false };
  const { start } = selection.detail;
  const hasSample = chosen.weekly.some(({ weekStart, n }) => weekStart === start && n > 0);
  return hasSample ? { supplier: row, lane, from: start, to: addDays(start, 6), isWeek: true } : null;
}

function SupplierTable({ rows, onSelect, query, suppliers }: {
  readonly rows: readonly SupplierTableRow[];
  readonly suppliers: readonly SupplierInput[];
  readonly query: DashboardQuery;
  readonly onSelect: (id: string) => void;
}) {
  const isPhone = useShellViewport().band === 'phone';
  const pagination = usePerformancePagination({ total: rows.length, pageSize: 20 });
  const overdue = useSupplierOverdueColumn(query, suppliers);
  return <Table<SupplierTableRow>
    className="dashboard-performance-table" size="small" rowKey="partyId" dataSource={rows}
    pagination={pagination}
    columns={[
      { title: '主体', rowScope: 'row', render: (_value, row) => <button type="button" id={supplierTriggerId(row.partyId)}
        className="dashboard-performance-link" aria-haspopup="dialog" onClick={() => onSelect(row.partyId)}>{row.name}</button> },
      { title: '期间表现', children: isPhone ? [kpiColumn('onTime')] : [kpiColumn('dueBatches'), kpiColumn('onTime')] },
      { title: '当前风险', children: isPhone ? [overdue] : [overdue, kpiColumn('openExceptions')] },
    ]}
    locale={{ emptyText: '所选范围内暂无已归属的供应商数据' }} />;
}

function useSupplierOverdueColumn(query: DashboardQuery, suppliers: readonly SupplierInput[]): TableColumnType<SupplierTableRow> {
  const sourcePath = createPath(useLocation());
  const focusLink = useDetailFocusLinks();
  useDetailReturnFocus(true, { sourcePath });
  const overdueBySupplier = new Map(suppliers.map((supplier) => [supplier.partyId, supplier.overdueNow.numerator]));
  return kpiColumn('overdueNow', (row, content) => {
    const overdue = overdueBySupplier.get(row.partyId);
    return overdue == null || overdue === 0 ? content : <Link to={supplierOverduePath(query, row.partyId)}
      className="dashboard-performance-link" aria-label={`查看 ${row.name} 当前逾期 ${overdue} 批`}
      {...focusLink(sourcePath, `supplier-performance-overdue:${row.partyId}`)}>{content}</Link>;
  });
}

function kpiColumn(key: keyof typeof COLUMN_LABEL,
  wrap?: (row: SupplierTableRow, content: ReactNode) => ReactNode): TableColumnType<SupplierTableRow> {
  return {
    title: COLUMN_LABEL[key],
    align: 'right',
    render: (_value, row) => {
      const cell = row.cells.find((item) => item.key === key);
      const text = <span className="dashboard-performance-number" data-tone={cell?.tone}>{cell?.text ?? EM_DASH}</span>;
      return wrap === undefined ? text : wrap(row, text);
    },
  };
}

function SupplierUnassigned({ counts }: { readonly counts: SupplierLoad['supplierUnassigned'] }) {
  if (counts === undefined || counts.dateChanges + counts.openExceptions === 0) return null;
  return <p className="dashboard-performance-note">未归属主体 · 期间改期 {counts.dateChanges} 次 · 当前开放异常 {counts.openExceptions} 条</p>;
}

function supplierTriggerId(partyId: string) {
  return `supplier-sample:${partyId}`;
}
