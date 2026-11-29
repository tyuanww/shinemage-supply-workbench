import { Button, Flex, Result, Skeleton, Typography } from 'antd';
import { businessDay } from '@sw/domain';
import { useCallback, useState, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { useCan } from '../../shared/actor.js';
import { read } from '../../shared/api/reads.js';
import { businessTimeZone } from '../../shared/business-time-zone.js';
import {
  DashboardChrome,
  dashboardQuery,
  dashboardSearch,
  loadDashboard,
  loadStuck,
  type DashboardPatch,
  type DashboardQuery,
  type DashboardView,
} from '../../features/performance/index.js';
import { scheduleRiskPath } from '../../features/progress/index.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { space } from '../../theme/tokens.js';
import { BuyerPanel } from './BuyerPanel.js';
import { StuckPanel } from './StuckPanel.js';
import { SupplierPanel } from './SupplierPanel.js';
import { useBoardLoad, type BoardLoad } from './board-load.js';

const VIEW_LABEL: Record<DashboardView, string> = {
  stuck: '卡点',
  suppliers: '供应商表现',
  buyers: '采购负荷',
  project: '项目进度',
};

export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const [now] = useState(() => new Date());
  const query = dashboardQuery(params.toString(), now);
  function onSearch(patch: DashboardPatch): void {
    setParams(dashboardSearch({ current: params.toString(), now, patch }));
  }
  if (query.view === 'project') return <Navigate to={scheduleRiskPath(params)} replace />;
  return <WorkbenchPage title={VIEW_LABEL[query.view]}>
    <Flex vertical gap={space[3]}>
      <DashboardChrome query={query} onSearch={onSearch} />
      <DashboardContent query={query} now={now} onSearch={onSearch} />
    </Flex>
  </WorkbenchPage>;
}

function DashboardContent({ query, now, onSearch }: {
  readonly query: DashboardQuery;
  readonly now: Date;
  readonly onSearch: (patch: DashboardPatch) => void;
}) {
  const canReadOverview = useCan('dashboard.read');
  const today = businessDay(now.toISOString(), businessTimeZone());
  const boards = useDashboardBoards(query, { today, canReadOverview });
  if (query.view === 'suppliers') return <BoardBody board={boards.suppliers}>
    {(data) => <SupplierPanel data={data} query={query} today={today} />}
  </BoardBody>;
  if (query.view === 'buyers') return <BoardBody board={boards.buyers}>
    {(data) => <BuyerPanel data={data} today={today} />}
  </BoardBody>;
  return <BoardBody board={boards.stuck} keepWhileUpdating>
    {(data, isUpdating) => <StuckPanel data={data} query={query} now={now} onSearch={onSearch} isUpdating={isUpdating}
      overview={canReadOverview ? boards : undefined} />}
  </BoardBody>;
}

function useDashboardBoards(query: DashboardQuery, { today, canReadOverview }: {
  readonly today: DashboardQuery['from'];
  readonly canReadOverview: boolean;
}) {
  const { from, to, lane, stage, bucket, cause, card, supplierPartyId, page, view } = query;
  const shouldShowOverview = canReadOverview && view === 'stuck';
  const suppliers = useCallback((signal: AbortSignal) => loadDashboard({ view: 'suppliers', from, to, lane }, signal), [from, to, lane]);
  const buyers = useCallback((signal: AbortSignal) => loadDashboard({ view: 'buyers', from, to, lane }, signal), [from, to, lane]);
  const schedule = useCallback((signal: AbortSignal) => read({ name: 'planProgress', from, to, signal }), [from, to]);
  const stuck = useCallback(
    (signal: AbortSignal) => loadStuck({ from: today, to: today, lane, stage, bucket, cause, card, page,
      ...(supplierPartyId === undefined ? {} : { supplierPartyId }) }, signal),
    [today, lane, stage, bucket, cause, card, supplierPartyId, page],
  );
  return {
    stuck: useBoardLoad(stuck, view === 'stuck'),
    suppliers: useBoardLoad(suppliers, shouldShowOverview || view === 'suppliers'),
    buyers: useBoardLoad(buyers, shouldShowOverview || view === 'buyers'),
    schedule: useBoardLoad(schedule, shouldShowOverview),
  };
}

function BoardBody<T>({ board, children, keepWhileUpdating }: {
  readonly board: BoardLoad<T>;
  readonly children: (loaded: T, isUpdating: boolean) => ReactNode;
  readonly keepWhileUpdating?: boolean;
}) {
  const { loaded, error, isUpdating } = board.state;
  if (error !== undefined) {
    return (
      <Result
        status="error"
        title="看板没有读出来"
        subTitle={error}
        extra={[
          <Button key="retry" type="primary" onClick={board.reload}>重试</Button>,
          <Button key="back" onClick={() => window.history.back()}>返回</Button>,
        ]}
      />
    );
  }
  if (loaded === null || (isUpdating && !keepWhileUpdating)) return <Skeleton active paragraph={{ rows: 8 }} />;
  return <>
    {isUpdating ? <Typography.Text type="secondary" role="status">数据在更新</Typography.Text> : null}
    {children(loaded, isUpdating)}
  </>;
}
