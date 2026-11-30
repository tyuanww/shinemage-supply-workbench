import { Skeleton } from 'antd';
import { COORDINATION_VIEW_LABELS, type CoordinationView } from './coordination-links.js';

export function DashboardLoading({ view, showOverview = false }: {
  readonly view: CoordinationView;
  readonly showOverview?: boolean;
}) {
  const hasSidePanel = showOverview || view === 'suppliers';
  return <div className="dashboard-loading">
    <span className="dashboard-visually-hidden" role="status">正在读取{COORDINATION_VIEW_LABELS[view]}…</span>
    <div className="dashboard-loading__panels" aria-busy="true">
      {showOverview || view === 'buyers' ? <LoadingMetrics showOverview={showOverview} /> : null}
      <div className="dashboard-split" data-split={hasSidePanel}>
        <div className="workbench-surface dashboard-loading__table" aria-hidden="true">
          <Skeleton paragraph={{ rows: 1, width: '52%' }} />
          <Skeleton title={false} paragraph={{ rows: 5, width: '100%' }} />
        </div>
        {hasSidePanel ? <div className="workbench-surface dashboard-loading__side" aria-hidden="true">
          <Skeleton paragraph={{ rows: 5, width: ['100%', '85%', '100%', '84%', '100%'] }} />
        </div> : null}
      </div>
    </div>
  </div>;
}

function LoadingMetrics({ showOverview }: { readonly showOverview: boolean }) {
  const items = <>{[1, 2, 3].map((item) =>
    <div className={showOverview ? 'coordination-action' : 'workbench-surface dashboard-loading__metric'} key={item}>
      <Skeleton title={false} paragraph={{ rows: 2, width: ['80%', '42%'] }} />
    </div>)}</>;
  if (!showOverview) return <div aria-hidden="true" className="metric-strip" data-compact="true">{items}</div>;
  return <div className="workbench-surface coordination-focus dashboard-loading__focus" aria-hidden="true">
    <Skeleton paragraph={false} title={{ width: '8rem' }} />
    <div className="coordination-priority">{items}</div>
  </div>;
}
