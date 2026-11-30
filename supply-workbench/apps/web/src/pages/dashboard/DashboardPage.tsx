import { Button, Flex, Result } from 'antd';
import { businessDay, type LocalDate } from '@sw/domain';
import { useCallback, useState } from 'react';
import { createPath, Link, Navigate, useLocation, useSearchParams } from 'react-router';
import { useCan } from '../../shared/actor.js';
import { businessTimeZone } from '../../shared/business-time-zone.js';
import {
  DashboardChrome,
  dashboardQuery,
  dashboardSearch,
  loadDashboard,
  type DashboardPatch,
  type DashboardQuery,
} from '../../features/performance/index.js';
import { scheduleRiskPath } from '../../features/progress/index.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { space } from '../../theme/tokens.js';
import { BuyerPanel } from './BuyerPanel.js';
import { StuckPanel } from './StuckPanel.js';
import { SupplierPanel } from './SupplierPanel.js';
import { useBoardLoad } from './board-load.js';
import { COORDINATION_VIEW_LABELS, coordinationViewPath, type CoordinationView } from './coordination-links.js';
import { DashboardLoading } from './DashboardLoading.js';
import { useOverviewLoad, useOverviewSchedule, type CoordinationOverview } from './overview-load.js';
import './coordination.css';

const COORDINATION_VIEWS: readonly CoordinationView[] = ['stuck', 'suppliers', 'buyers'];

export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const [now] = useState(() => new Date());
  const canReadOverview = useCan('dashboard.read');
  const query = dashboardQuery(params.toString(), now);
  function onSearch(patch: DashboardPatch): void {
    setParams(dashboardSearch({ current: params.toString(), now, patch }));
  }
  if (query.view === 'project') return <Navigate to={scheduleRiskPath(params)} replace />;
  return <WorkbenchPage title={COORDINATION_VIEW_LABELS[query.view]}>
    <Flex vertical gap={space[3]}>
      {canReadOverview ? <DashboardViewNav query={query} /> : null}
      <DashboardChrome query={query} onSearch={onSearch} />
      <div className="dashboard-content">
        <DashboardContent query={query} now={now} onSearch={onSearch} canReadOverview={canReadOverview} />
      </div>
    </Flex>
  </WorkbenchPage>;
}

function DashboardViewNav({ query }: { readonly query: DashboardQuery }) {
  const address = createPath(useLocation());
  return <nav className="coordination-nav" aria-label="管理看板视图">
    <ul>{COORDINATION_VIEWS.map((view) => {
      const isCurrent = view === query.view;
      return <li key={view}><Link to={isCurrent ? address : coordinationViewPath(query, view)}
        aria-current={isCurrent ? 'page' : undefined}>{COORDINATION_VIEW_LABELS[view]}</Link></li>;
    })}</ul>
  </nav>;
}

function DashboardContent({ query, now, onSearch, canReadOverview }: {
  readonly query: DashboardQuery;
  readonly now: Date;
  readonly onSearch: (patch: DashboardPatch) => void;
  readonly canReadOverview: boolean;
}) {
  const today = businessDay(now.toISOString(), businessTimeZone());
  if (query.view === 'suppliers' || query.view === 'buyers') {
    return <PerformanceContent key={query.view} view={query.view} query={query} today={today} />;
  }
  const overviewScope = canReadOverview ? `${query.from}:${query.to}` : 'list';
  return <OverviewContent key={overviewScope} query={query} now={now} today={today} onSearch={onSearch} canReadOverview={canReadOverview} />;
}

type OverviewContentProps = {
  readonly query: DashboardQuery;
  readonly now: Date;
  readonly today: LocalDate;
  readonly onSearch: (patch: DashboardPatch) => void;
  readonly canReadOverview: boolean;
};

function OverviewContent(props: OverviewContentProps) {
  const schedule = useOverviewSchedule(props.query, props.canReadOverview);
  return <OverviewLaneContent key={props.query.lane} {...props} schedule={schedule} />;
}

function OverviewLaneContent({ query, now, today, onSearch, canReadOverview, schedule }: OverviewContentProps & {
  readonly schedule: CoordinationOverview['schedule'];
}) {
  const state = useOverviewLoad(query, { today, canReadOverview, schedule });
  if (state.kind === 'loading') return <DashboardLoading view="stuck" showOverview={canReadOverview} />;
  if (state.kind === 'error') return <DashboardError message={state.message} onRetry={state.reload} />;
  return <StuckPanel data={state.list} query={query} now={now} onSearch={onSearch} isUpdating={state.isUpdating} overview={state.summary} />;
}

function PerformanceContent({ view, query, today }: {
  readonly view: 'suppliers' | 'buyers';
  readonly query: DashboardQuery;
  readonly today: LocalDate;
}) {
  const { from, to, lane } = query;
  const load = useCallback((signal: AbortSignal) => loadDashboard({ view, from, to, lane }, signal), [view, from, to, lane]);
  const { state, reload } = useBoardLoad(load);
  if (state.kind === 'loading') return <DashboardLoading view={view} />;
  if (state.kind === 'error') return <DashboardError message={state.message} onRetry={reload} />;
  const { data } = state;
  return data.view === 'suppliers' ? <SupplierPanel data={data} query={query} today={today} /> : <BuyerPanel data={data} today={today} />;
}

function DashboardError({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return <Result status="error" title="看板没有读出来" subTitle={message} extra={[
    <Button key="retry" type="primary" onClick={onRetry}>重试</Button>,
    <Button key="back" onClick={() => window.history.back()}>返回</Button>,
  ]} />;
}
