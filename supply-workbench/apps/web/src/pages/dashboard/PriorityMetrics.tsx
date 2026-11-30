import { CalendarX2, ChevronRight, CircleAlert, UserRoundPlus, type LucideIcon } from 'lucide-react';
import type { StuckDashboard } from '@sw/contracts';
import { createPath, Link, useLocation } from 'react-router';
import type { DashboardPatch, DashboardQuery } from '../../features/performance/index.js';
import { useDetailFocusLink } from '../../shared/hooks/detail-return-focus.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { coordinationSchedulePath } from './coordination-links.js';
import type { CoordinationOverview } from './overview-load.js';

export function PriorityMetrics({ data, schedule, query, onSearch }: {
  readonly data: StuckDashboard;
  readonly schedule: CoordinationOverview['schedule'];
  readonly query: DashboardQuery;
  readonly onSearch: (patch: DashboardPatch) => void;
}) {
  const sourcePath = createPath(useLocation());
  const scheduleLink = useDetailFocusLink(sourcePath, 'coordination-schedule-metric');
  const blocked = schedule.state.kind === 'ready' ? schedule.state.data.blocked : null;
  return <section className="stuck-surface coordination-focus" aria-labelledby="coordination-focus-title">
    <h2 id="coordination-focus-title">今天先协调什么</h2>
    <div className="coordination-priority">
      <button type="button" className="coordination-action" data-tone="danger" aria-pressed={query.card === 'overdue'}
        onClick={() => onSearch({ card: 'overdue', stage: null, bucket: null, cause: null, page: 1 })}>
        <ActionContents icon={CircleAlert} label="逾期批次" count={data.kpis.overdue} unit="批" />
      </button>
      <button type="button" className="coordination-action" data-tone="warning" aria-pressed={query.cause === 'missing_owner'}
        aria-description="按当前清单条件统计" onClick={() => onSearch({ cause: 'missing_owner', page: 1 })}>
        <ActionContents icon={UserRoundPlus} label="待分派批次" count={data.causeCounts.missing_owner} unit="批" />
      </button>
      <Link to={coordinationSchedulePath(query, 'blocked')} className="coordination-action" data-tone="warning" {...scheduleLink}>
        <ActionContents icon={CalendarX2} label="受阻排期" count={blocked} unit="项" />
      </Link>
    </div>
  </section>;
}

function ActionContents({ icon: Icon, label, count, unit }: {
  readonly icon: LucideIcon;
  readonly label: string;
  readonly count: number | null;
  readonly unit: '批' | '项';
}) {
  return <>
    <span className="coordination-action__icon"><Icon aria-hidden="true" size={18} /></span>
    <span className="coordination-action__body">
      <span>{label}</span>
      {count === null
        ? <span className="coordination-action__unavailable">暂未读到</span>
        : <span className="coordination-action__count">{formatQuantity(count)} <small>{unit}</small></span>}
    </span>
    <ChevronRight className="coordination-action__arrow" aria-hidden="true" size={16} />
  </>;
}
