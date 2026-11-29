import { Alert, Button, Empty, Flex, Result, Skeleton, Typography } from 'antd';
import { businessDay } from '@sw/domain';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { businessTimeZone } from '../../shared/business-time-zone.js';
import {
  buyerView,
  DashboardChrome,
  dashboardQuery,
  dashboardSearch,
  loadDashboard,
  loadStuck,
  supplierView,
  type DashboardLoad,
  type DashboardPatch,
  type DashboardQuery,
  type DashboardView,
} from '../../features/performance/index.js';
import { scheduleRiskPath } from '../../features/progress/index.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { space } from '../../theme/tokens.js';
import { BuyerPanel } from './BuyerPanel.js';
import { BuyerLoadSummary, SupplierRateChart } from './dashboard-charts.js';
import { ManagementMeetingPanel } from './ManagementMeetingPanel.js';
import { StuckPanel } from './StuckPanel.js';
import { SupplierPanel } from './SupplierPanel.js';
import { SupplierTrend } from './SupplierTrend.js';

const VIEW_LABEL: Record<DashboardView, string> = {
  stuck: '卡点',
  suppliers: '供应商表现',
  buyers: '采购负荷',
  project: '项目进度',
  meeting: '管理周会',
};

type BoardState<T> = {
  readonly loaded: T | null;
  readonly error: string | undefined;
  readonly isUpdating: boolean;
};

type BoardLoad<T> = {
  readonly state: BoardState<T>;
  readonly reload: () => void;
};

export function DashboardPage() {
  const [params, setParams] = useSearchParams();
  const [now] = useState(() => new Date());
  const query = dashboardQuery(params.toString(), now);
  const { from, to, lane, stage, bucket, cause, card, page, view } = query;
  const today = businessDay(now.toISOString(), businessTimeZone());
  const performance = useCallback(() => loadDashboard({ from, to, lane }), [from, to, lane]);
  const stuck = useCallback(
    () => loadStuck({ from: today, to: today, lane, stage, bucket, cause, card, page }),
    [today, lane, stage, bucket, cause, card, page],
  );
  const performanceBoard = useBoardLoad(performance, view === 'suppliers' || view === 'buyers');
  const stuckBoard = useBoardLoad(stuck, view === 'stuck');
  const onSearch = (patch: DashboardPatch): void => {
    setParams(dashboardSearch({ current: params.toString(), now, patch }));
  };
  if (view === 'project') return <Navigate to={scheduleRiskPath(params)} replace />;
  return (
    <WorkbenchPage title={VIEW_LABEL[view]}>
      <Flex vertical gap={space[3]}>
        {view === 'meeting' ? null : <DashboardChrome query={query} onSearch={onSearch} />}
        {view === 'meeting' ? <ManagementMeetingPanel now={now} /> : view === 'stuck' ? (
          <BoardBody board={stuckBoard.state} onRetry={stuckBoard.reload} keepWhileUpdating>
            {(data, isUpdating) => <StuckPanel data={data} query={query} now={now} onSearch={onSearch} isUpdating={isUpdating} />}
          </BoardBody>
        ) : (
          <BoardBody board={performanceBoard.state} onRetry={performanceBoard.reload}>
            {(loaded) => <ActiveView view={view} loaded={loaded} query={query} />}
          </BoardBody>
        )}
      </Flex>
    </WorkbenchPage>
  );
}

function useBoardLoad<T>(load: () => Promise<T>, isEnabled: boolean): BoardLoad<T> {
  const [result, setResult] = useState<{
    readonly load: () => Promise<T>;
    readonly revision: number;
    readonly loaded: T | null;
    readonly error: string | undefined;
  } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!isEnabled) return;
    let isCurrent = true;
    load().then(
      (loaded) => {
        if (isCurrent) setResult({ load, revision, loaded, error: undefined });
      },
      (error: unknown) => {
        if (isCurrent) setResult((previous) => ({ load, revision, loaded: previous?.loaded ?? null, error: boardFailure(error) }));
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [load, revision, isEnabled]);
  const isUpdating = result?.load !== load || result.revision !== revision;
  return {
    state: { loaded: result?.loaded ?? null, error: isUpdating ? undefined : result.error, isUpdating },
    reload: () => setRevision((value) => value + 1),
  };
}

function boardFailure(error: unknown): string {
  const failure = readFailureOf(error);
  return failure === null ? '看板没有载入' : failureText(failure);
}

function BoardBody<T>(props: {
  readonly board: BoardState<T>;
  readonly onRetry: () => void;
  readonly children: (loaded: T, isUpdating: boolean) => ReactNode;
  readonly keepWhileUpdating?: boolean;
}) {
  const { loaded, error, isUpdating } = props.board;
  if (error !== undefined) {
    return (
      <Result
        status="error"
        title="看板没有读出来"
        subTitle={error}
        extra={[
          <Button key="retry" type="primary" onClick={props.onRetry}>重试</Button>,
          <Button key="back" onClick={() => window.history.back()}>返回</Button>,
        ]}
      />
    );
  }
  if (loaded === null || (isUpdating && !props.keepWhileUpdating)) return <Skeleton active paragraph={{ rows: 8 }} />;
  return <>
    {isUpdating ? <Typography.Text type="secondary" role="status">数据在更新</Typography.Text> : null}
    {props.children(loaded, isUpdating)}
  </>;
}

function ActiveView(props: {
  readonly view: 'suppliers' | 'buyers';
  readonly query: DashboardQuery;
  readonly loaded: DashboardLoad;
}) {
  if (props.view === 'suppliers') return <SupplierBoard loaded={props.loaded} query={props.query} />;
  return <BuyerBoard loaded={props.loaded} />;
}

function SupplierBoard(props: { readonly loaded: DashboardLoad; readonly query: DashboardQuery }) {
  const rows = supplierView({ rows: props.loaded.suppliers });
  const unassigned = props.loaded.supplierUnassigned;
  const hasUnassigned = unassigned !== undefined && unassigned.dateChanges + unassigned.openExceptions > 0;
  if (rows.length === 0 && !hasUnassigned) return <Empty description="这段时间没有供应商数据，可调整周期或线别。" />;
  return (
    <Flex vertical gap={space[3]}>
      {hasUnassigned ? <Alert type="info" showIcon title={`未归属改期 ${unassigned.dateChanges} 条 · 未归属开放异常 ${unassigned.openExceptions} 条`} /> : null}
      <SupplierPanel rows={rows} from={props.query.from} to={props.query.to} lane={props.query.lane} />
      <SupplierRateChart inputs={props.loaded.suppliers} />
      <SupplierTrend key={JSON.stringify([props.query.from, props.query.to, props.query.lane])} suppliers={props.loaded.suppliers} lane={props.query.lane} />
    </Flex>
  );
}

function BuyerBoard(props: { readonly loaded: DashboardLoad }) {
  const rows = buyerView({ rows: props.loaded.buyers, lane: props.loaded.buyerLane });
  if (rows.length === 0 && (props.loaded.unassignedExceptions ?? 0) === 0) return <Empty description="这段时间没有采购负荷数据，可调整周期或线别。" />;
  return (
    <Flex vertical gap={space[3]}>
      <BuyerLoadSummary inputs={props.loaded.buyers} />
      <BuyerPanel rows={rows} unassignedExceptions={props.loaded.unassignedExceptions} lane={props.loaded.buyerLane} />
    </Flex>
  );
}
