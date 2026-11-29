import { CalendarX2, UserRoundPlus } from 'lucide-react';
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
  return <div className="coordination-priority" role="group" aria-label="待分派批次与受阻排期">
    <button type="button" className="stuck-metric" data-tone="warning" aria-pressed={query.cause === 'missing_owner'}
      aria-description="按清单的线别、供应商、阶段、停留天数和逾期条件统计"
      onClick={() => onSearch({ cause: 'missing_owner', page: 1 })}>
      <span className="stuck-metric__label">待分派批次<UserRoundPlus aria-hidden="true" size={16} /></span>
      <span className="stuck-metric__value">{formatQuantity(data.causeCounts.missing_owner)} <small>批</small></span>
    </button>
    <Link to={coordinationSchedulePath(query, 'blocked')} className="stuck-metric" data-tone="warning" {...scheduleLink}>
      <span className="stuck-metric__label">受阻排期<CalendarX2 aria-hidden="true" size={16} /></span>
      <span className="stuck-metric__value">{formatQuantity(blocked)} <small>项</small></span>
    </Link>
  </div>;
}
