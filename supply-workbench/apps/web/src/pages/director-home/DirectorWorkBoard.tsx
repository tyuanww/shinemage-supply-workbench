import { ClockCircleOutlined, EyeOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Alert, Button, Skeleton } from 'antd';
import type { LocalDate } from '@sw/domain';
import { useCallback, useMemo, useRef, type ReactNode, type Ref } from 'react';
import { Link, useOutletContext } from 'react-router';
import { useShellViewport, type ShellView } from '../../features/shell/index.js';
import { MetricStrip } from '../../shared/ui/analytics.js';
import { navGlyph } from '../../shared/ui/nav-glyph.js';
import { WorkDetails } from './WorkDetails.js';
import { WorkRiskDrawer } from './WorkRiskDrawer.js';
import { homeRiskStore, homeScopeLabel, homeWorkParams, type HomeWorkLocation } from './home-location.js';
import { lineInScope, type BrandScope } from './project-register.js';
import type { useWorkRegister } from './use-work-register.js';
import { initialFilter, inView, ownerLoads, VIEWS, type View, type WorkRow } from './work-register.js';

function Shortcuts() {
  const { nav } = useOutletContext<ShellView>();
  const routes = nav.filter((row) => row.to !== '/home');
  return <nav aria-label="可用功能" className="director-shortcuts">
    {routes.map((row) => <Link key={row.to} to={row.destinations?.[0]?.to ?? row.to}>
      <span aria-hidden="true">{navGlyph(row.to)}</span>
      {row.label}
    </Link>)}
  </nav>;
}

type ChangeLocation = (next: HomeWorkLocation) => void;
type StoreMemberships = ReadonlyMap<string, Set<string | null>>;

function scopedWorkRows({ rows, scope, memberships }: {
  readonly rows: readonly WorkRow[]; readonly scope: BrandScope; readonly memberships: StoreMemberships;
}) {
  if (scope === 'all') return rows;
  const includes = (id: string) => lineInScope(scope, memberships.get(id));
  return rows.filter((row) => includes(row.line.id))
    .map((row) => ({ ...row, related: row.related.filter((parent) => includes(parent.id)) }));
}

export function DirectorWorkBoard({ location, onLocationChange, today, children, memberships, brandsReady, register }: {
  readonly memberships: StoreMemberships; readonly brandsReady: boolean;
  readonly location: HomeWorkLocation; readonly onLocationChange: ChangeLocation;
  readonly today: LocalDate; readonly children: ReactNode; readonly register: ReturnType<typeof useWorkRegister>;
}) {
  const { drawer, filter, scope } = location;
  const { load, retry } = register;
  const rows = useMemo(() => load?.kind === 'ready' ? scopedWorkRows({ rows: load.rows, scope, memberships }) : [], [load, memberships, scope]);
  const isPending = load === undefined || (scope !== 'all' && !brandsReady);
  const isReady = !isPending && load.kind === 'ready';
  const riskRows = rows.filter((row) => inView(row, 'risk'));
  const riskControl = useRef<HTMLButtonElement>(null);
  const focusRiskControl = useCallback(() => riskControl.current?.focus({ preventScroll: true }), []);
  const heading = useRef<HTMLElement>(null);
  const isPhone = useShellViewport().band === 'phone';
  const selectView = (view: View) => {
    onLocationChange({ ...location, filter: { ...initialFilter, view }, page: 1, isSearchOpen: false, drawer: null });
    if (view === 'risk') {
      heading.current?.focus({ preventScroll: true });
      heading.current?.scrollIntoView({ block: isPhone ? 'start' : 'nearest' });
    }
  };
  return <div className="director-board">
    {isPending ? <Skeleton active /> : load.kind === 'error'
      ? <Alert type="error" showIcon title="事项清单暂未读出" description={load.message} action={<Button onClick={retry}>重试</Button>} />
      : <WorkMetrics rows={rows} riskCount={riskRows.length} view={filter.view}
        riskControl={riskControl} onSelect={selectView} />}
    <div className="director-board-columns">
      <div className="director-tracking-column">
        {isReady && <WorkDetails key={scope} rows={rows} owners={ownerLoads(rows)} location={location} onLocationChange={onLocationChange} today={today} heading={heading} />}
        <Shortcuts />
      </div>
      <div className="director-projects-column">{children}</div>
    </div>
    {isReady && <WorkRiskDrawer key={scope} rows={riskRows} isOpen={drawer?.kind === 'risk'} store={homeRiskStore(scope)} scopeLabel={homeScopeLabel(scope)} today={today}
      search={homeWorkParams(location)} onClose={() => onLocationChange({ ...location, drawer: null })}
      onClosed={focusRiskControl} />}
  </div>;
}

function WorkMetrics({ rows, riskCount, view, riskControl, onSelect }: {
  readonly rows: readonly WorkRow[]; readonly riskCount: number; readonly view: View;
  readonly riskControl: Ref<HTMLButtonElement>; readonly onSelect: (view: View) => void;
}) {
  const keys: readonly View[] = ['all', 'risk', 'watch'];
  const hints = { all: '每条成品或物料订单行算一件', risk: '已逾期或确认到货晚于需求', watch: '交期、异常或负责人需要跟踪' };
  const icons = { all: <UnorderedListOutlined />, risk: <ClockCircleOutlined />, watch: <EyeOutlined /> };
  return <div className="director-metrics"><MetricStrip ariaLabel="事项概览" items={keys.map((key) => ({
    key, label: VIEWS[key], value: key === 'risk' ? riskCount : rows.filter((row) => inView(row, key)).length, unit: '件',
    hint: hints[key], icon: icons[key],
    action: { isActive: key === view, select: () => onSelect(key), ...(key === 'risk' ? { trigger: riskControl } : {}) },
  }))} /></div>;
}
