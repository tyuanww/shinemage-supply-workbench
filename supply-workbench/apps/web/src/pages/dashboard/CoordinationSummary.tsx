import { Skeleton } from 'antd';
import { ArrowUpRight, Building2, CalendarRange, UsersRound, type LucideIcon } from 'lucide-react';
import type { ProjectProgress } from '@sw/contracts';
import { useId, type ReactNode } from 'react';
import { createPath, Link, useLocation } from 'react-router';
import type { BuyerInput, DashboardLoad, DashboardQuery, SupplierInput } from '../../features/performance/index.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { formatQuantity } from '../../shared/ui/format.js';
import type { BoardLoad } from './board-load.js';
import {
  buyerOverduePath, coordinationAnalysisPath, coordinationSchedulePath, supplierOrdersPath, supplierOverduePath,
} from './coordination-links.js';
import './coordination.css';

type SupplierLoad = Extract<DashboardLoad, { view: 'suppliers' }>;
type BuyerLoad = Extract<DashboardLoad, { view: 'buyers' }>;

export type CoordinationOverview = {
  readonly suppliers: BoardLoad<SupplierLoad>;
  readonly buyers: BoardLoad<BuyerLoad>;
  readonly schedule: BoardLoad<ProjectProgress>;
};

const SUMMARY_LIMIT = 3;

export function CoordinationSummary({ overview, query, asOf }: {
  readonly overview: CoordinationOverview;
  readonly query: DashboardQuery;
  readonly asOf: string;
}) {
  const { schedule, suppliers, buyers } = overview;
  const sourcePath = createPath(useLocation());
  useDetailReturnFocus(!suppliers.state.isUpdating && !buyers.state.isUpdating && !schedule.state.isUpdating, { sourcePath });
  return <aside className="coordination-summary" aria-label="协调概览">
    <ScheduleSummary board={schedule} query={query} />
    <SummaryCard title="供应商风险" icon={Building2} href={coordinationAnalysisPath(query, 'suppliers')} linkLabel="供应商表现"
      caption={<>快照 <time dateTime={asOf}>{asOf}</time></>}>
      <SummaryRead board={suppliers} title="供应商风险">
        {(data) => <SupplierRisks rows={data.suppliers} query={query} />}
      </SummaryRead>
    </SummaryCard>
    <SummaryCard title="成员负荷" icon={UsersRound} href={coordinationAnalysisPath(query, 'buyers')} linkLabel="采购负荷"
      caption={<>快照 <time dateTime={asOf}>{asOf}</time></>}>
      <SummaryRead board={buyers} title="成员负荷">
        {(data) => <BuyerWorkload rows={data.buyers} query={query} />}
      </SummaryRead>
    </SummaryCard>
  </aside>;
}

function ScheduleSummary({ board, query }: { readonly board: CoordinationOverview['schedule']; readonly query: DashboardQuery }) {
  const project = board.state.isUpdating || board.state.error !== undefined ? null : board.state.loaded;
  const { from, to } = project ?? query;
  const asOf = project?.details?.asOf;
  return <SummaryCard title="排期任务" icon={CalendarRange} href={coordinationSchedulePath(query)} linkLabel="查看排期"
    caption={<><time dateTime={from}>{from}</time> 至 <time dateTime={to}>{to}</time><br />
      全部线别{asOf === undefined ? null : <> · 快照 <time dateTime={asOf}>{asOf}</time></>}</>}>
    <SummaryRead board={board} title="排期任务">
      {(loaded) => <ScheduleCounts project={loaded} query={query} />}
    </SummaryRead>
  </SummaryCard>;
}

function ScheduleCounts({ project, query }: { readonly project: ProjectProgress; readonly query: DashboardQuery }) {
  return <dl className="coordination-schedule">
    <div><dt>受阻</dt><dd>
      <SummaryLink to={coordinationSchedulePath(query, 'blocked')} label={`查看受阻排期 ${project.blocked} 项`}
        className="coordination-number" sourceLink="coordination-schedule-blocked">
        {formatQuantity(project.blocked)} <small>项</small>
      </SummaryLink>
    </dd></div>
    <div><dt>逾期</dt><dd>
      <SummaryLink to={coordinationSchedulePath(query, 'overdue')} label={`查看逾期排期 ${project.overdue} 项`}
        className="coordination-number" sourceLink="coordination-schedule-overdue">
        {formatQuantity(project.overdue)} <small>项</small>
      </SummaryLink>
    </dd></div>
    <div><dt>已完成／全部</dt><dd className="coordination-number">
      {formatQuantity(project.done)} <small>/</small> {formatQuantity(project.total)} <small>项</small>
    </dd></div>
  </dl>;
}

function SupplierRisks({ rows, query }: { readonly rows: readonly SupplierInput[]; readonly query: DashboardQuery }) {
  const ranked = rows.filter(({ overdueNow, openExceptions }) => positive(overdueNow.numerator) || positive(openExceptions.numerator))
    .sort((left, right) => (right.overdueNow.numerator ?? 0) - (left.overdueNow.numerator ?? 0)
      || (right.openExceptions.numerator ?? 0) - (left.openExceptions.numerator ?? 0) || left.partyId.localeCompare(right.partyId));
  if (ranked.length === 0) return <p className="coordination-empty">当前线别没有已归属的逾期或开放异常。</p>;
  return <ul className="coordination-people">
    {ranked.slice(0, SUMMARY_LIMIT).map((row) => <SupplierRisk key={row.partyId} row={row} query={query} />)}
  </ul>;
}

function SupplierRisk({ row, query }: { readonly row: SupplierInput; readonly query: DashboardQuery }) {
  const name = row.displayName ?? '未命名供应商';
  const overdue = row.overdueNow.numerator;
  const exceptions = row.openExceptions.numerator;
  return <li className="coordination-person">
    <div className="coordination-person__main">
      <span className="coordination-avatar" aria-hidden="true"><Building2 size={15} /></span>
      <SummaryLink to={supplierOrdersPath(query, row.partyId)} label={`查看 ${name} 的关联订单`}
        className="coordination-person__name" sourceLink={`coordination-supplier:${row.partyId}`}>{name}</SummaryLink>
    </div>
    <div className="coordination-person__figures">
      {positive(overdue) ? <SummaryLink to={supplierOverduePath(query, row.partyId)} label={`查看 ${name} 当前逾期 ${overdue} 批`}
        className="coordination-risk" sourceLink={`coordination-supplier-overdue:${row.partyId}`}>
        逾期 {formatQuantity(overdue)} 批
      </SummaryLink> : null}
      {positive(exceptions) ? <span className="coordination-exception">异常 {formatQuantity(exceptions)} 条</span> : null}
    </div>
  </li>;
}

function BuyerWorkload({ rows, query }: { readonly rows: readonly BuyerInput[]; readonly query: DashboardQuery }) {
  const ranked = rows.filter(({ openBatches }) => openBatches > 0)
    .sort((left, right) => right.overdue - left.overdue || right.openBatches - left.openBatches || left.buyerId.localeCompare(right.buyerId));
  if (ranked.length === 0) return <p className="coordination-empty">当前线别没有已分派的开放批次。</p>;
  return <ul className="coordination-people">
    {ranked.slice(0, SUMMARY_LIMIT).map((row) => <BuyerWork key={row.buyerId} row={row} query={query} />)}
  </ul>;
}

function BuyerWork({ row, query }: { readonly row: BuyerInput; readonly query: DashboardQuery }) {
  const name = row.name ?? '未命名成员';
  return <li className="coordination-person">
    <div className="coordination-person__main">
      <span className="coordination-avatar" aria-hidden="true">{Array.from(name.trim())[0] ?? '·'}</span>
      <SummaryLink to={`/members?${new URLSearchParams({ member: row.buyerId })}`} label={`查看成员 ${name}`}
        className="coordination-person__name" sourceLink={`coordination-member:${row.buyerId}`}>{name}</SummaryLink>
    </div>
    <div className="coordination-person__figures">
      <span>在跟 {formatQuantity(row.openBatches)} 批</span>
      {row.overdue > 0 ? <SummaryLink to={buyerOverduePath(query, row.buyerId)} label={`查看 ${name} 当前逾期 ${row.overdue} 批`}
        className="coordination-risk" sourceLink={`coordination-member-overdue:${row.buyerId}`}>
        逾期 {formatQuantity(row.overdue)} 批
      </SummaryLink> : null}
    </div>
  </li>;
}

function positive(value: number | null): value is number {
  return value !== null && value > 0;
}

function SummaryRead<T>({ board, title, children }: {
  readonly board: BoardLoad<T>;
  readonly title: string;
  readonly children: (value: T) => ReactNode;
}) {
  const { error, isUpdating, loaded } = board.state;
  if (error !== undefined) return <div className="coordination-read-error">
    <p role="status">{title}没有读出来，{error}</p>
    <button className="stuck-link" type="button" onClick={board.reload}>重试{title}</button>
  </div>;
  return isUpdating || loaded === null
    ? <div aria-busy="true" aria-label={`正在读取${title}`}><Skeleton active title={false} paragraph={{ rows: 2 }} /></div>
    : children(loaded);
}

function SummaryCard({ title, icon: Icon, href, linkLabel, caption, children }: {
  readonly title: string;
  readonly icon: LucideIcon;
  readonly href: string;
  readonly linkLabel: string;
  readonly caption: ReactNode;
  readonly children: ReactNode;
}) {
  const heading = useId();
  return <section className="workbench-surface coordination-card" aria-labelledby={heading}>
    <header>
      <div className="coordination-card__title">
        <Icon size={17} aria-hidden="true" />
        <h2 id={heading}>{title}</h2>
      </div>
      <SummaryLink to={href} sourceLink={`coordination-card:${title}`} className="coordination-card__more">
        {linkLabel}<ArrowUpRight size={13} aria-hidden="true" />
      </SummaryLink>
    </header>
    <p className="coordination-card__caption">{caption}</p>
    {children}
  </section>;
}

function SummaryLink({ to, label, sourceLink, className, children }: {
  readonly to: string;
  readonly label?: string;
  readonly sourceLink: string;
  readonly className: string;
  readonly children: ReactNode;
}) {
  const sourcePath = createPath(useLocation());
  const link = useDetailFocusLink(sourcePath, sourceLink);
  return <Link to={to} aria-label={label} className={className} {...link}>{children}</Link>;
}
