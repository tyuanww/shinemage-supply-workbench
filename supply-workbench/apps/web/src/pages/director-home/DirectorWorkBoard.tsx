import { ClockCircleOutlined, EyeOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Alert, Button, Skeleton } from 'antd';
import type { LocalDate } from '@sw/domain';
import { useCallback, useMemo, useRef, type ReactNode, type RefCallback } from 'react';
import { Link, useOutletContext } from 'react-router';
import { useShellViewport } from '../../features/shell/index.js';
import type { HomeShortcut } from '../../shared/page-manifest.js';
import { MetricStrip, type MetricItem } from '../../shared/ui/analytics.js';
import { navGlyph } from '../../shared/ui/nav-glyph.js';
import { WorkDetails, WorkDetailsStatus } from './WorkDetails.js';
import { useRiskInboxLink } from './work-risk-links.js';
import { WorkRiskDrawer } from './WorkRiskDrawer.js';
import { homeRiskInboxStore, homeRiskStore, homeScopeLabel, homeWorkParams, type HomeWorkLocation } from './home-location.js';
import { lineInScope, type BrandScope } from './project-register.js';
import { initialFilter, inView, isRiskSignal, ownerLoads, VIEWS, watchIncludes, type View, type WorkRow } from './work-register.js';

function Shortcuts() {
  const context = useOutletContext<{ readonly homeShortcuts: readonly HomeShortcut[] } | null>();
  const routes = context?.homeShortcuts ?? [];
  return <nav aria-label="可用功能" className="director-shortcuts">
    {routes.map((row) => <Link key={row.to} to={row.to}>
      <span aria-hidden="true">{navGlyph(row.icon)}</span>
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

export type WorkBoardRead =
  | { readonly kind: 'pending' }
  | { readonly kind: 'ready'; readonly rows: readonly WorkRow[] }
  | { readonly kind: 'error'; readonly title: string; readonly message: string; readonly retry: () => void };

export function DirectorWorkBoard({ location, onLocationChange, today, children, memberships, hasUnassigned, work }: {
  readonly memberships: StoreMemberships; readonly hasUnassigned: boolean;
  readonly location: HomeWorkLocation; readonly onLocationChange: ChangeLocation;
  readonly today: LocalDate; readonly children: ReactNode; readonly work: WorkBoardRead;
}) {
  const { drawer, filter, scope } = location;
  const rows = useMemo(() => work.kind === 'ready' ? scopedWorkRows({ rows: work.rows, scope, memberships }) : [], [work, memberships, scope]);
  const { viewRows, shouldHideRiskOptions } = workView(rows, location);
  const riskControl = useRef<HTMLElement>(null);
  const setRiskControl = useCallback<RefCallback<HTMLElement>>((element) => { riskControl.current = element; }, []);
  const riskLink = useRiskInboxLink({ location, trigger: setRiskControl, isReady: work.kind === 'ready' });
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
    <WorkMetrics counts={{ all: rows.length, risk: viewRows.risk.length, watch: viewRows.watch.length }} view={filter.view} riskControl={setRiskControl} riskLink={riskLink}
      onSelect={work.kind === 'ready' ? selectView : undefined} isPending={work.kind === 'pending'} />
    <div className="director-board-columns">
      <div className="director-tracking-column">
        {work.kind === 'ready' ? <WorkDetails key={scope} rows={rows} viewRows={viewRows[filter.view]}
          removeRiskOptions={shouldHideRiskOptions} owners={ownerLoads(rows)} location={location}
          onLocationChange={onLocationChange} today={today} heading={heading} emptyText={emptyWorkText({ scope, rows, hasUnassigned })} />
          : <WorkUnavailable work={work} />}
        <Shortcuts />
      </div>
      <div className="director-projects-column">{children}</div>
    </div>
    {work.kind === 'ready' && <WorkRiskDrawer key={scope} rows={viewRows.risk} isOpen={drawer?.kind === 'risk'} store={homeRiskStore(scope)} scopeLabel={homeScopeLabel(scope)} today={today}
      search={homeWorkParams(location)} onClose={() => onLocationChange({ ...location, drawer: null })}
      onClosed={focusRiskControl} />}
  </div>;
}

function workView(rows: readonly WorkRow[], { filter, scope, drawer }: HomeWorkLocation) {
  const shouldDeduplicateWatch = filter.view !== 'risk' && !isRiskSignal(filter.signal)
    && drawer?.kind !== 'risk' && homeRiskInboxStore(scope) !== null;
  return {
    viewRows: { all: rows, watch: rows.filter((row) => watchIncludes(row, shouldDeduplicateWatch)), risk: rows.filter((row) => inView(row, 'risk')) },
    shouldHideRiskOptions: filter.view === 'watch' && shouldDeduplicateWatch,
  };
}

function emptyWorkText({ scope, rows, hasUnassigned }: {
  readonly scope: BrandScope; readonly rows: readonly WorkRow[]; readonly hasUnassigned: boolean;
}) {
  if (rows.length > 0 || scope === 'all' || scope === 'unassigned') return '当前条件没有匹配事项';
  return hasUnassigned ? '当前店铺暂无已确认归属的进行中事项。可切到「未分店铺」查看未归属事项。'
    : '当前店铺暂无已确认归属的进行中事项。';
}

function WorkUnavailable({ work }: { readonly work: Exclude<WorkBoardRead, { kind: 'ready' }> }) {
  if (work.kind === 'pending') return <div className="director-work-skeleton" aria-hidden="true"><WorkDetailsStatus>
    <Skeleton title={{ width: '100%' }} paragraph={{ rows: 6, width: '100%' }} />
  </WorkDetailsStatus></div>;
  return <WorkDetailsStatus><Alert type="error" showIcon title={work.title} description={work.message}
    action={<Button onClick={work.retry}>重试</Button>} /></WorkDetailsStatus>;
}

function WorkMetrics({ counts, view, riskControl, riskLink, onSelect, isPending }: {
  readonly counts: Readonly<Record<View, number>>; readonly view: View;
  readonly riskControl: RefCallback<HTMLElement>; readonly riskLink: MetricItem['link']; readonly onSelect: ((view: View) => void) | undefined; readonly isPending: boolean;
}) {
  const keys: readonly View[] = ['all', 'risk', 'watch'];
  const hints = { all: '每条成品或物料订单行算一件', risk: '下一要货批次已逾期或确认到货晚于需求的订单行', watch: '交期、异常或负责人需要跟踪' };
  const icons = { all: <UnorderedListOutlined />, risk: <ClockCircleOutlined />, watch: <EyeOutlined /> };
  return <div className="director-metrics" aria-hidden={isPending || undefined} data-pending={isPending}><MetricStrip ariaLabel="事项概览" items={keys.map((key) => ({
    key, label: VIEWS[key], value: onSelect === undefined ? '—' : counts[key],
    ...(onSelect === undefined ? {} : { unit: key === 'risk' ? '行' : '件' }),
    hint: hints[key], icon: icons[key],
    ...(onSelect === undefined ? {} : key === 'risk' && riskLink !== undefined ? { link: riskLink }
      : { action: { isActive: key === view, select: () => onSelect(key),
      ...(key === 'risk' ? { trigger: riskControl } : {}) } }),
  }))} /></div>;
}
