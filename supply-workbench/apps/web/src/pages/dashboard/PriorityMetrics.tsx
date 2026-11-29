import { CalendarX2, CircleAlert, UserRoundPlus } from 'lucide-react';
import type { StuckDashboard } from '@sw/contracts';
import { createPath, Link, useLocation } from 'react-router';
import type { DashboardPatch, DashboardQuery } from '../../features/performance/index.js';
import { useDetailFocusLink } from '../../shared/hooks/detail-return-focus.js';
import { formatQuantity } from '../../shared/ui/format.js';
import type { CoordinationOverview } from './CoordinationSummary.js';
import { coordinationSchedulePath } from './coordination-links.js';

export function PriorityMetrics({ data, schedule, query, onSearch }: {
  readonly data: StuckDashboard;
  readonly schedule: CoordinationOverview['schedule'];
  readonly query: DashboardQuery;
  readonly onSearch: (patch: DashboardPatch) => void;
}) {
  const sourcePath = createPath(useLocation());
  const scheduleLink = useDetailFocusLink(sourcePath, 'coordination-schedule-metric');
  const blocked = schedule.state.isUpdating || schedule.state.error !== undefined ? null : schedule.state.loaded?.blocked ?? null;
  return <section className="stuck-surface coordination-focus" aria-labelledby="coordination-focus-title">
    <header>
      <h2 id="coordination-focus-title">今天先协调什么</h2>
      <p>打开具体批次查交付，或查看有哪些排期卡住。</p>
    </header>
    <div className="coordination-priority">
      <button type="button" className="stuck-metric" data-tone="danger" aria-pressed={query.card === 'overdue'}
        onClick={() => onSearch({ card: 'overdue', stage: null, bucket: null, cause: null, page: 1 })}>
        <span className="stuck-metric__label">追逾期批次<CircleAlert aria-hidden="true" size={16} /></span>
        <span className="stuck-metric__value">{formatQuantity(data.kpis.overdue)} <small>批</small></span>
      </button>
      <button type="button" className="stuck-metric" data-tone="warning" aria-pressed={query.cause === 'missing_owner'}
        aria-description="按当前清单条件统计" onClick={() => onSearch({ cause: 'missing_owner', page: 1 })}>
        <span className="stuck-metric__label">找待分派批次<UserRoundPlus aria-hidden="true" size={16} /></span>
        <span className="stuck-metric__value">{formatQuantity(data.causeCounts.missing_owner)} <small>批</small></span>
      </button>
      <Link to={coordinationSchedulePath(query, 'blocked')} className="stuck-metric" data-tone="warning" {...scheduleLink}>
        <span className="stuck-metric__label">查受阻排期<CalendarX2 aria-hidden="true" size={16} /></span>
        <span className="stuck-metric__value">{formatQuantity(blocked)} <small>项</small></span>
      </Link>
    </div>
  </section>;
}
