import { Button, Flex, Result, Skeleton, Typography } from 'antd';
import { businessDay } from '@sw/domain';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useSearchParams } from 'react-router';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { businessTimeZone } from '../../shared/business-time-zone.js';
import {
  DashboardChrome,
  dashboardQuery,
  dashboardSearch,
  loadDashboard,
  loadStuck,
  type DashboardPatch,
  type DashboardView,
} from '../../features/performance/index.js';
import { scheduleRiskPath } from '../../features/progress/index.js';
import { WorkbenchPage } from '../../shared/ui/page.js';
import { space } from '../../theme/tokens.js';
import { BuyerPanel } from './BuyerPanel.js';
import { StuckPanel } from './StuckPanel.js';
import { SupplierPanel } from './SupplierPanel.js';

const VIEW_LABEL: Record<DashboardView, string> = {
  stuck: '卡点',
  suppliers: '供应商表现',
  buyers: '采购负荷',
  project: '项目进度',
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
  const performanceView = view === 'buyers' ? 'buyers' : 'suppliers';
  const performance = useCallback(() => loadDashboard({ view: performanceView, from, to, lane }), [performanceView, from, to, lane]);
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
        <DashboardChrome query={query} onSearch={onSearch} />
        {view === 'stuck' ? (
          <BoardBody board={stuckBoard.state} onRetry={stuckBoard.reload} keepWhileUpdating>
            {(data, isUpdating) => <StuckPanel data={data} query={query} now={now} onSearch={onSearch} isUpdating={isUpdating} />}
          </BoardBody>
        ) : (
          <BoardBody board={performanceBoard.state} onRetry={performanceBoard.reload}>
            {(data) => data.view === 'suppliers' ? <SupplierPanel data={data} query={query} today={today} /> : <BuyerPanel data={data} today={today} />}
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
