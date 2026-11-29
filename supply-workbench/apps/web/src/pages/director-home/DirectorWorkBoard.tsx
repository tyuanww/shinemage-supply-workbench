import { ClockCircleOutlined, EyeOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Alert, Button, Col, Flex, Row, Skeleton } from 'antd';
import { lineInScope } from './project-register.js';
import type { LocalDate } from '@sw/domain';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useOutletContext } from 'react-router';
import type { ShellView } from '../../features/shell/index.js';
import { failureText, readFailureOf } from '../../shared/api/reads.js';
import { MetricStrip, type MetricItem } from '../../shared/ui/analytics.js';
import { navGlyph } from '../../shared/ui/nav-glyph.js';
import { space } from '../../theme/tokens.js';
import { WorkDetails } from './WorkDetails.js';
import { WorkRiskDrawer } from './WorkRiskDrawer.js';
import { homeRiskStore, homeScopeLabel, homeWorkParams, type HomeWorkLocation } from './home-location.js';
import { initialFilter, inView, loadWorkLines, ownerLoads, VIEWS, workRows, type View, type WorkRow } from './work-register.js';

type Load = { kind: 'ready'; rows: WorkRow[] } | { kind: 'error'; message: string };
function useWorkRegister(today: LocalDate) {
  const [load, setLoad] = useState<Load>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    loadWorkLines('all', controller.signal).then((lines) => {
      if (!controller.signal.aborted) setLoad({ kind: 'ready', rows: workRows(lines, today) });
    }).catch((error: unknown) => {
      const failure = readFailureOf(error);
      if (!controller.signal.aborted && failure !== null) setLoad({ kind: 'error', message: failureText(failure) });
    });
    return () => controller.abort();
  }, [today, revision]);
  return { load, retry: () => { setLoad(undefined); setRevision((value) => value + 1); } };
}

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

export function DirectorWorkBoard({ location, onLocationChange, today, children, memberships, brandsReady }: {
  readonly memberships: Map<string, Set<string | null>>; readonly brandsReady: boolean;
  readonly location: HomeWorkLocation; readonly onLocationChange: ChangeLocation;
  readonly today: LocalDate; readonly children: ReactNode;
}) {
  const { scope } = location;
  const { load, retry } = useWorkRegister(today);
  const rows = useMemo(() => {
    if (load?.kind !== 'ready') return [];
    if (scope === 'all') return load.rows;
    const includes = (id: string) => lineInScope(scope, memberships.get(id));
    return load.rows.filter((row) => includes(row.line.id)).map((row) => ({ ...row, related: row.related.filter((p) => includes(p.id)) }));
  }, [load, memberships, scope]);
  return <Row className="director-board" align="stretch" gutter={[space[3], space[3]]}>
    <Col xs={24} lg={16} style={{ minWidth: 0 }}><Flex vertical gap={space[3]}>
      <Shortcuts />
      {load === undefined || (scope !== 'all' && !brandsReady) ? <Skeleton active /> : load.kind === 'error'
        ? <Alert type="error" showIcon title="事项清单暂未读出" description={load.message} action={<Button onClick={retry}>重试</Button>} />
        : <FilteredWork key={scope} rows={rows} today={today} location={location} onLocationChange={onLocationChange} />}
    </Flex></Col>
    <Col xs={24} lg={8} style={{ minWidth: 0 }}><Flex vertical gap={space[3]}>
      {children}
    </Flex></Col>
  </Row>;
}

function FilteredWork({ rows, location, onLocationChange, today }: {
  readonly rows: WorkRow[]; readonly location: HomeWorkLocation; readonly onLocationChange: ChangeLocation; readonly today: LocalDate;
}) {
  const { filter, drawer, scope } = location;
  const riskRows = rows.filter((row) => inView(row, 'risk'));
  const riskControl = useRef<HTMLButtonElement>(null);
  const focusRiskControl = useCallback(() => riskControl.current?.focus({ preventScroll: true }), []);
  const riskId = useId();
  const riskAction = {
    dialog: { id: riskId, isOpen: drawer === 'risk', trigger: riskControl },
    select: () => onLocationChange({ ...location, drawer: 'risk' }),
  };
  return <>
    <WorkMetrics rows={rows} riskCount={riskRows.length} view={filter.view} riskAction={riskAction}
      onSelect={(view) => onLocationChange({ ...location, filter: { ...initialFilter, view }, page: 1 })} />
    <WorkDetails rows={rows} owners={ownerLoads(rows)} location={location} onLocationChange={onLocationChange} />
    <WorkRiskDrawer id={riskId} rows={riskRows} isOpen={drawer === 'risk'} store={homeRiskStore(scope)} scopeLabel={homeScopeLabel(scope)} today={today}
      search={homeWorkParams(location).toString()} onClose={() => onLocationChange({ ...location, drawer: null })}
      onClosed={focusRiskControl} />
  </>;
}

function WorkMetrics({ rows, riskCount, view, riskAction, onSelect }: {
  readonly rows: readonly WorkRow[]; readonly riskCount: number; readonly view: View;
  readonly riskAction: NonNullable<MetricItem['action']>; readonly onSelect: (view: View) => void;
}) {
  const keys: readonly View[] = ['all', 'risk', 'watch'];
  const hints = { all: '每条成品或物料订单行算一件', risk: '已逾期或确认到货晚于需求', watch: '交期、异常或负责人需要跟踪' };
  const tones = { all: 'neutral', risk: 'danger', watch: 'warning' } as const;
  const icons = { all: <UnorderedListOutlined />, risk: <ClockCircleOutlined />, watch: <EyeOutlined /> };
  return <div className="director-metrics"><MetricStrip ariaLabel="事项概览" items={keys.map((key) => ({
    key, label: VIEWS[key], value: key === 'risk' ? riskCount : rows.filter((row) => inView(row, key)).length, unit: '件',
    hint: hints[key], tone: tones[key], icon: icons[key],
    action: key === 'risk' ? riskAction : { isActive: key === view, select: () => onSelect(key) },
  }))} /></div>;
}
