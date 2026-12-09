import { Table, type TableColumnsType } from 'antd';
import { useEffect, useId, useMemo, useRef } from 'react';
import { createPath, Link, useLocation, useSearchParams } from 'react-router';
import type { LocalDate } from '@sw/domain';
import { buyerSelectionParams, buyerView, EM_DASH, readBuyerSelection, type BuyerBarRow, type BuyerDrillSelection, type DashboardLoad } from '../../features/performance/index.js';
import { useShellViewport } from '../../features/shell/index.js';
import { useDetailFocusLink, useDetailFocusLinks, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { BuyerDrillDrawer } from './BuyerDrillDrawer.js';
import { BuyerLoadSummary } from './dashboard-charts.js';
import { usePerformancePagination } from './performance-pagination.js';
import './dashboard-performance.css';

type BuyerLoad = Extract<DashboardLoad, { view: 'buyers' }>;
type LoadField = 'openLines' | 'dueToday' | 'missingDate' | 'openExceptions' | 'followUpsInPeriod';

const DETAIL_FIELDS: readonly { readonly title: string; readonly dataIndex: LoadField }[] = [
  { title: '在跟订单行', dataIndex: 'openLines' },
  { title: '今日应到', dataIndex: 'dueToday' },
  { title: '缺确认日期', dataIndex: 'missingDate' },
  { title: '当前开放异常', dataIndex: 'openExceptions' },
  { title: '期间跟进', dataIndex: 'followUpsInPeriod' },
];

const unassignedTriggerId = 'buyer-unassigned-exceptions';

export function BuyerPanel({ data, today }: { readonly data: BuyerLoad; readonly today: LocalDate }) {
  const { buyerLane: lane, unassignedExceptions } = data;
  const rows = [...buyerView({ rows: data.buyers, lane })]
    .sort((left, right) => right.overdue - left.overdue || right.openBatches - left.openBatches);
  const headingId = useId();
  const { heading, selection, isMissing, choose, closeDetail } = useBuyerSelection(rows, lane);
  const membersLink = useDetailFocusLink(createPath(useLocation()), 'buyer-members');
  useDetailReturnFocus(true);

  return <div className="dashboard-buyer-layout">
    <BuyerLoadSummary inputs={data.buyers} />
    <section className="workbench-surface dashboard-performance-panel" aria-labelledby={headingId}>
      <header className="dashboard-panel-heading dashboard-performance-heading">
        <h2 id={headingId} ref={heading} tabIndex={-1}>已归属负责人</h2>
        <p>
          {rows.length} 位负责人 · 当前负荷截至 {today} · <Link to="/members" className="dashboard-performance-link dashboard-buyer-members-link" {...membersLink}>按负责人查看</Link>
        </p>
      </header>
      <BuyerTable rows={rows} onDrill={(id) => choose({ kind: 'overdue', buyerId: id })} />
      <div className="dashboard-performance-note">
        <BuyerUnassigned count={unassignedExceptions} onDrill={() => choose({ kind: 'unassigned-exceptions' })} />
        <p>当前批次按线别统计。开放异常和期间跟进仅按全部线别统计。</p>
      </div>
      {isMissing ? <p className="dashboard-performance-note" role="status">
        原明细已不在当前查询范围。 <button type="button" className="dashboard-performance-link" onClick={closeDetail}>关闭提示</button>
      </p> : null}
    </section>
    {selection === null ? null : <BuyerDrillDrawer key={JSON.stringify(selection)} selection={selection} today={today} onClose={closeDetail} />}
  </div>;
}

function useBuyerSelection(rows: readonly BuyerBarRow[], lane: BuyerLoad['buyerLane']) {
  const [params, setParams] = useSearchParams();
  const requested = readBuyerSelection(params);
  const buyer = requested?.kind === 'overdue' ? rows.find(({ buyerId }) => buyerId === requested.buyerId) : undefined;
  const buyerId = buyer?.buyerId;
  const buyerName = buyer === undefined ? undefined : buyerLabel(buyer);
  const hasUnassigned = requested?.kind === 'unassigned-exceptions' && lane === 'all';
  const selection = useMemo<BuyerDrillSelection | null>(() => {
    if (buyerId !== undefined && buyerName !== undefined) return { kind: 'overdue', buyerId, buyerName, lane };
    return hasUnassigned ? { kind: 'unassigned-exceptions' } : null;
  }, [buyerId, buyerName, lane, hasUnassigned]);
  const heading = useRef<HTMLHeadingElement>(null);
  const returnFocus = useRef<string | null>(null);
  const hasRequest = requested !== null;

  useEffect(() => {
    if (hasRequest || returnFocus.current === null) return;
    const id = returnFocus.current;
    returnFocus.current = null;
    const frame = window.requestAnimationFrame(() => (document.getElementById(id) ?? heading.current)?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [hasRequest]);

  function choose(value: Parameters<typeof buyerSelectionParams>[1]) {
    setParams((previous) => buyerSelectionParams(previous, value), { replace: true, preventScrollReset: true });
  }

  function closeDetail() {
    returnFocus.current = requested?.kind === 'overdue' ? buyerTriggerId(requested.buyerId) : unassignedTriggerId;
    choose(null);
  }

  return { heading, selection, isMissing: hasRequest && selection === null, choose, closeDetail };
}

function BuyerTable({ rows, onDrill }: { readonly rows: readonly BuyerBarRow[]; readonly onDrill: (id: string) => void }) {
  const isPhone = useShellViewport().band === 'phone';
  const pagination = usePerformancePagination({ total: rows.length, pageSize: 20 });
  const sourcePath = createPath(useLocation());
  const focusLink = useDetailFocusLinks();
  const maximum = rows.reduce((highest, row) => Math.max(highest, row.openBatches), 1);
  const columns: TableColumnsType<BuyerBarRow> = [
    { title: '负责人', rowScope: 'row', render: (_value, row) =>
      <Link to={row.href} {...focusLink(sourcePath, `buyer-order-list:${row.buyerId}`)} aria-label={`${buyerLabel(row)}的订单行`}>{buyerLabel(row)}</Link> },
    { title: '开放批次', dataIndex: 'openBatches', align: 'right', render: (value: number) => <span className="dashboard-buyer-count">
      <span>{value}</span>
      <span className="dashboard-buyer-bar" aria-hidden="true"><span style={{ inlineSize: `${value / maximum * 100}%` }} /></span>
    </span> },
    { title: '逾期批次', dataIndex: 'overdue', align: 'right', render: (value: number, row) => value === 0 ? 0
      : <button type="button" id={buyerTriggerId(row.buyerId)} className="dashboard-performance-link dashboard-buyer-overdue"
        aria-label={`${buyerLabel(row)}，逾期 ${value} 批`} aria-haspopup="dialog" onClick={() => onDrill(row.buyerId)}>{value}</button> },
  ];
  return <Table<BuyerBarRow> className="dashboard-performance-table" size="small" rowKey="buyerId" dataSource={rows}
    columns={isPhone ? columns : [...columns, ...DETAIL_FIELDS.map((field) => ({ ...field, align: 'right' as const }))]}
    locale={{ emptyText: '所选范围内暂无已归属负责人的数据' }}
    pagination={pagination}
    {...(isPhone ? { expandable: { expandedRowRender: buyerDetails } } : {})} />;
}

function BuyerUnassigned({ count, onDrill }: { readonly count: number | null; readonly onDrill: () => void }) {
  if (count === null) return <p>未归属开放异常 · 仅全部线别统计</p>;
  if (count === 0) return <p>未归属开放异常 0 条</p>;
  return <button type="button" id={unassignedTriggerId} className="dashboard-performance-link" aria-haspopup="dialog" onClick={onDrill}>
    未归属开放异常 {count} 条
  </button>;
}

function buyerDetails(row: BuyerBarRow) {
  return <dl className="dashboard-performance-figures">
    {DETAIL_FIELDS.map(({ title, dataIndex }) => <div key={dataIndex}><dt>{title}</dt><dd>{row[dataIndex]}</dd></div>)}
  </dl>;
}

function buyerTriggerId(id: string) {
  return `buyer-overdue:${id}`;
}

function buyerLabel(row: BuyerBarRow) {
  return row.name === EM_DASH ? '未命名负责人' : row.name;
}
