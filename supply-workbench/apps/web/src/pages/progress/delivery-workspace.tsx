import { useState, type Key, type ReactNode, type RefObject } from 'react';
import { Link } from 'react-router';
import { CalendarClock, CalendarDays, ChevronDown, ClipboardCheck, ClockArrowUp, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { localDate, weekStart, type LocalDate } from '@sw/domain';
import { businessToday, useFollowUpSearch } from '../../features/follow-up/index.js';
import { matchesProgressDrill, PROGRESS_STAYS, progressDrillKey, progressDrillLabel, readProgressDrill, type ProgressDrill, type ProgressInsight, type ProgressRow, type ProgressStay } from '../../features/progress/index.js';
import { FilterSelect } from '../../shared/ui/filter-select.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { resetProgressPagination } from './store-query.js';
import { progressOaOptions } from './store-order.js';
import type { ProgressData } from './progress-load.js';
import { DELIVERY_VIEWS, deliveryOrders, deliveryPeriod, readDeliveryWeek, type DeliveryOrder, type DeliveryPeriod, type DeliveryView } from './delivery-workspace-model.js';
import { DeliveryResults } from './delivery-workspace-results.js';
import './delivery-workspace.css';

const viewInfo = {
  expected: { icon: CalendarDays, tone: 'brand', basis: '按下一批采购确认日' },
  required: { icon: CalendarClock, tone: 'info', basis: '所选周有需求，确认日未填' },
  review: { icon: ClipboardCheck, tone: 'warning', basis: '批次、日期或店铺待核' },
  late: { icon: ClockArrowUp, tone: 'danger', basis: '确认到货日晚于工厂需求日' },
} satisfies Record<DeliveryView, { readonly icon: typeof CalendarDays; readonly tone: string; readonly basis: string }>;

type DeliveryWorkspaceProps = {
  readonly filters: ReactNode;
  readonly data: ProgressData;
  readonly scopedRows: readonly ProgressRow[];
  readonly insight: ProgressInsight;
  readonly notes: Readonly<Record<string, string>>;
  readonly now: Date;
  readonly isLoaded: boolean;
  readonly region: RefObject<HTMLDivElement | null>;
  readonly isSourceMissing: boolean;
  readonly search: string;
  readonly oa: string | null;
  readonly stay: ProgressStay | null;
  readonly drill: ProgressDrill;
  readonly setOa: (oa: string | null) => void;
  readonly setStay: (stay: ProgressStay | null) => void;
  readonly setDrill: (drill: ProgressDrill) => void;
  readonly clearFilters: () => void;
  readonly page: number;
  readonly pageSize: number;
  readonly setPage: (page: number) => void;
  readonly setPageSize: (size: number) => void;
  readonly expanded: readonly string[];
  readonly setExpanded: (ids: readonly Key[]) => void;
  readonly error: string;
  readonly retry: () => void;
};

export function DeliveryWorkspace(props: DeliveryWorkspaceProps) {
  const [params, setParams] = useFollowUpSearch();
  const period = deliveryPeriod(params.get('deliveryWeek'), localDate(businessToday(undefined, props.now)));
  const view = DELIVERY_VIEWS.find((item) => item === params.get('deliveryView'));
  const orders = deliveryOrders({ data: props.data, rows: props.scopedRows, period });
  const viewOrders = view === undefined ? orders : orders.filter(({ views }) => views.includes(view));
  const matching = viewOrders.filter(({ row }) => matchesProgressDrill(row, props.drill));
  const overdue = viewOrders.filter(({ row }) => row.arrival.kind === 'overdue').length;
  const write = (key: 'deliveryWeek' | 'deliveryView', value: string | null) => {
    const next = resetProgressPagination(params);
    if (value === null) next.delete(key);
    else next.set(key, value);
    setParams(next, { preventScrollReset: true });
  };
  const hasFilters = view !== undefined || props.drill.kind !== 'all' || props.oa !== null || props.stay !== null;
  const isReadable = props.isLoaded && (props.error === '' || props.data.rows.length > 0);
  return <div className="delivery-workspace">
    <DeliveryControls {...props} period={period} onWeek={(week) => write('deliveryWeek', week)} />
    <DeliveryMetrics orders={orders.filter(({ row }) => matchesProgressDrill(row, props.drill))} period={period} isReadable={isReadable} view={view}
      onView={(next) => write('deliveryView', next === view ? null : next)} />
    <div className="delivery-surface delivery-results" ref={props.region} role="region" aria-label="按店铺交付结果" tabIndex={-1}>
      <DeliveryResultHeading {...props} period={period} isReadable={isReadable} hasFilters={hasFilters} count={matching.length} overdue={overdue} view={view} />
      {props.isSourceMissing ? <p role="status" className="delivery-notice">当前页找不到原记录入口，已保留筛选。</p> : null}
      <DeliveryResults {...props} orders={matching} hasFilters={hasFilters} />
    </div>
  </div>;
}

type DeliveryOrderFilterProps = Pick<DeliveryWorkspaceProps, 'data' | 'insight' | 'oa' | 'stay' | 'drill' | 'setOa' | 'setStay' | 'setDrill'>;

function DeliveryControls(props: DeliveryOrderFilterProps & {
  readonly filters: ReactNode;
  readonly period: DeliveryPeriod;
  readonly onWeek: (value: LocalDate | null) => void;
}) {
  const { period } = props;
  return <section className="delivery-surface delivery-controls" aria-label="店铺交付筛选">
    <header className="delivery-controls-heading">
      <h2>店铺交付</h2>
      <p>查成品订单什么时候到，以及哪笔还需要跟进。</p>
    </header>
    <div className="delivery-controls-main">
      {props.filters}
      <label className="delivery-field">
        <span>所在周</span>
        <input type="date" aria-label="所在周" value={period.from} min="0002-01-01" max="9998-12-31" onChange={(event) => {
          const selected = readDeliveryWeek(event.currentTarget.value);
          if (selected !== null) props.onWeek(selected === weekStart(period.today) ? null : selected);
        }} />
      </label>
      <div className="delivery-period">
        <span><time dateTime={period.from}>{period.from}</time> 至 <time dateTime={period.to}>{period.to}</time></span>
        {!period.isCurrent ? <button type="button" className="delivery-quiet-action" onClick={() => props.onWeek(null)}>回到本周</button> : null}
      </div>
      <ProcurementCutoff />
    </div>
    <DeliveryMoreFilters {...props} />
  </section>;
}

function DeliveryMoreFilters(props: DeliveryOrderFilterProps) {
  return <details className="delivery-more-filters">
    <summary><SlidersHorizontal aria-hidden="true" size={16} /> 更多筛选 <ChevronDown aria-hidden="true" size={16} /></summary>
    <div className="delivery-controls-secondary">
      <DeliveryOaFilter data={props.data} oa={props.oa} setOa={props.setOa} />
      <FilterSelect name="stay" aria-label="停留天数" value={props.stay ?? ''} onChange={(event) => {
        props.setStay(PROGRESS_STAYS.find(({ bucket }) => bucket === event.currentTarget.value)?.bucket ?? null);
      }}>
        <option value="">全部停留</option>
        {PROGRESS_STAYS.map(({ bucket, label }) => <option key={bucket} value={bucket}>{label}</option>)}
      </FilterSelect>
      <DeliveryStageFilter insight={props.insight} drill={props.drill} onDrill={props.setDrill} />
    </div>
  </details>;
}

function DeliveryOaFilter({ data, oa, setOa }: Pick<DeliveryOrderFilterProps, 'data' | 'oa' | 'setOa'>) {
  const [search, setSearch] = useState('');
  const term = search.trim().toLocaleLowerCase();
  const choices = progressOaOptions([...data.lines.values()]).filter(({ value, label }) =>
    value === '' || value === oa || label.toLocaleLowerCase().includes(term));
  return <div className="delivery-oa-filter">
    <input type="search" aria-label="搜索 OA 选项" placeholder="搜索 OA 编号" value={search} onChange={(event) => setSearch(event.target.value)} />
    <FilterSelect name="oa" aria-label="OA 需求" value={oa ?? ''} onChange={(event) => setOa(event.currentTarget.value || null)}>
      {choices.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
      {oa === null || choices.some(({ value }) => value === oa) ? null : <option value={oa}>{oa}</option>}
    </FilterSelect>
  </div>;
}

function DeliveryStageFilter({ insight, drill, onDrill }: Pick<DeliveryWorkspaceProps, 'insight' | 'drill'> & {
  readonly onDrill: (drill: ProgressDrill) => void;
}) {
  const selected = drill.kind === 'stage' ? drill.stage : null;
  const isAbsent = selected !== null && !insight.stages.some(({ key }) => key === selected);
  return <FilterSelect name="stage" aria-label="订单阶段" value={selected === null ? '' : progressDrillKey(drill)} onChange={(event) => onDrill(readProgressDrill(event.currentTarget.value))}>
    <option value="">全部阶段</option>
    {isAbsent ? <option value={progressDrillKey(drill)}>{progressDrillLabel(drill)}</option> : null}
    {insight.stages.map(({ key, label }) => <option key={key} value={`stage:${key}`}>{label}</option>)}
  </FilterSelect>;
}

function DeliveryMetrics({ orders, period, isReadable, view, onView }: {
  readonly orders: readonly DeliveryOrder[];
  readonly period: DeliveryPeriod;
  readonly isReadable: boolean;
  readonly view: DeliveryView | undefined;
  readonly onView: (view: DeliveryView) => void;
}) {
  return <div className="delivery-metrics" role="group" aria-label="交付范围">
    {DELIVERY_VIEWS.map((key) => {
      const { icon: Icon, tone, basis } = viewInfo[key];
      const count = orders.filter((order) => order.views.includes(key)).length;
      return <button key={key} type="button" className="delivery-surface delivery-metric" data-tone={tone} disabled={!isReadable}
        aria-pressed={view === key} onClick={() => onView(key)}>
        <Icon className="delivery-metric-icon" size={17} aria-hidden="true" />
        <span className="delivery-metric-label">{deliveryViewLabel(key, period)}</span>
        <span className="delivery-metric-count">{isReadable ? <>{formatQuantity(count)} <small>行</small></> : '—'}</span>
        <span className="delivery-metric-basis">{basis}</span>
      </button>;
    })}
  </div>;
}

function DeliveryResultHeading(props: Pick<DeliveryWorkspaceProps, 'isLoaded' | 'drill' | 'setDrill' | 'oa' | 'stay' | 'clearFilters'> & {
  readonly period: DeliveryPeriod;
  readonly isReadable: boolean;
  readonly hasFilters: boolean;
  readonly count: number;
  readonly overdue: number;
  readonly view: DeliveryView | undefined;
}) {
  const status = props.isReadable ? `匹配 ${formatQuantity(props.count)} 行` : props.isLoaded ? '' : '正在读取订单行';
  return <>
    <div className="delivery-result-heading">
      <div>
        <h2>订单清单</h2>
        <p role="status">{status}</p>
      </div>
      <div className="delivery-result-tools">
        {props.isReadable ? <button type="button" className="delivery-outline-action" aria-pressed={props.drill.kind === 'overdue'}
          onClick={() => props.setDrill({ kind: props.drill.kind === 'overdue' ? 'all' : 'overdue' })}>成品逾期未到 {props.overdue} 行</button> : null}
        {props.hasFilters ? <button type="button" className="delivery-quiet-action" onClick={props.clearFilters}><RotateCcw size={14} aria-hidden="true" /> 清空筛选</button> : null}
        <Link to="/today?view=arrivals" className="delivery-quiet-action">去在途待收</Link>
      </div>
    </div>
    {props.hasFilters ? <DeliveryActiveFilters {...props} /> : null}
  </>;
}

function DeliveryActiveFilters({ view, period, oa, stay, drill }: Pick<DeliveryWorkspaceProps, 'oa' | 'stay' | 'drill'> & {
  readonly view: DeliveryView | undefined;
  readonly period: DeliveryPeriod;
}) {
  return <div className="delivery-active-filters" role="group" aria-label="已应用的筛选">
    {view === undefined ? null : <span>{deliveryViewLabel(view, period)}</span>}
    {oa === null ? null : <span>{oa === 'unlinked' ? '未关联 OA' : `OA ${oa}`}</span>}
    {stay === null ? null : <span>{progressDrillLabel({ kind: 'stay', bucket: stay })}</span>}
    {drill.kind === 'all' ? null : <span>{progressDrillLabel(drill)}</span>}
  </div>;
}

function deliveryViewLabel(view: DeliveryView, { isCurrent }: DeliveryPeriod): string {
  switch (view) {
    case 'expected': return isCurrent ? '本周应到' : '当周应到';
    case 'required': return '需求待确认';
    case 'review': return '交付待核';
    case 'late': return '确认日晚于需求';
  }
}
