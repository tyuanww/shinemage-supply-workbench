import { Table, type TableColumnType } from 'antd';
import { ArrowUpRight } from 'lucide-react';
import { useLayoutEffect, useRef, type ReactNode, type Ref } from 'react';
import { useNavigationType } from 'react-router';
import type { StuckDashboard } from '@sw/contracts';
import { batchStatusLabel } from '@sw/domain';
import { formatQuantity, formatTableDate } from '../../shared/ui/format.js';
import {
  EM_DASH,
  STUCK_BUCKETS,
  stuckView,
  type DashboardPatch,
  type DashboardQuery,
  type StuckFilters,
  type StuckTableRow,
  type StuckView,
} from '../../features/performance/index.js';
import { topBar } from '../../theme/tokens.js';
import { useShellViewport } from '../../features/shell/index.js';
import { StuckSelection, stuckTriggerId, useStuckSelection } from './StuckSelection.js';
import { mobileStuckColumns } from './stuck-mobile.js';
import { CAUSE_LABEL, CauseFilter, SourceLinks } from './cause-filter.js';
import { CoordinationSummary } from './CoordinationSummary.js';
import type { CoordinationOverview } from './overview-load.js';
import { PriorityMetrics } from './PriorityMetrics.js';
import './stuck-panel.css';

type StuckScope = StuckFilters & { readonly supplierPartyId?: string | null };
type SearchHandler = (patch: DashboardPatch) => void;
type TextKey = 'stageLabel' | 'name' | 'waiting' | 'owner';

const CLEAR_BATCH_FILTERS: StuckFilters = { stage: null, bucket: null, cause: null, card: null };
const CLEAR_FILTERS: StuckScope = { ...CLEAR_BATCH_FILTERS, supplierPartyId: null };

const BATCH_FILTERS = [
  { key: 'openBatches', label: '全部开放批次', filters: CLEAR_BATCH_FILTERS },
  { key: 'awaitingDate', label: '待确认日期', filters: { ...CLEAR_BATCH_FILTERS, stage: 'awaiting_date' } },
  { key: 'shippedNotReceived', label: '已发待收', filters: { ...CLEAR_BATCH_FILTERS, card: 'in_transit' } },
  { key: 'overdue', label: '逾期', filters: { ...CLEAR_BATCH_FILTERS, card: 'overdue' } },
] as const;

export function StuckPanel(props: {
  readonly data: StuckDashboard;
  readonly query: DashboardQuery;
  readonly isUpdating: boolean;
  readonly onSearch: SearchHandler;
  readonly now: Date;
  readonly overview: CoordinationOverview | undefined;
}) {
  const { data, query, onSearch, isUpdating, overview } = props;
  const isPhone = useShellViewport().band === 'phone';
  const listRef = useStuckListFocus(query.supplierPartyId);
  const supplierName = selectedSupplierName(query.supplierPartyId, overview);
  const { batchId, select } = useStuckSelection({ list: listRef, requestedPage: query.page, displayedPage: isUpdating ? undefined : data.page });
  const stuck = stuckView({ items: data.items, distribution: data.distribution, stage: query.stage, bucket: query.bucket });
  const filterList = (patch: DashboardPatch) => {
    onSearch(patch);
    listRef.current?.focus();
  };
  const selection = <StuckSelection batchId={batchId} data={data} rows={stuck.rows} now={props.now}
    isUpdating={isUpdating || (batchId !== null && data.page !== query.page)} listRef={listRef} onClose={() => select(null)} />;
  return (
    <div className="stuck-board">
      {overview === undefined ? null : <PriorityMetrics data={data} schedule={overview.schedule} query={query} onSearch={filterList} />}
      <div className="stuck-board__results dashboard-split" data-split={overview !== undefined}>
        <StuckList ref={listRef} data={data} query={query} rows={stuck.rows} isUpdating={isUpdating} now={props.now} isPhone={isPhone}
          supplierName={supplierName} selection={selection} onSearch={onSearch} onClear={() => filterList(CLEAR_FILTERS)}
          showOverdueFilter={overview === undefined}
          onOpen={(batch) => select(batch.batchId, data.page === query.page ? undefined : data.page)} />
        <div className="stuck-board__rail">
          {overview === undefined ? null : <CoordinationSummary overview={overview} query={query} asOf={data.asOf} />}
          <DwellTable dwell={stuck.dwell} onSearch={filterList} />
        </div>
      </div>
      <SourceLinks key={data.asOf} asOf={data.asOf} />
    </div>
  );
}

function useStuckListFocus(supplierPartyId: DashboardQuery['supplierPartyId']) {
  const listRef = useRef<HTMLElement>(null);
  const previousSupplier = useRef<DashboardQuery['supplierPartyId']>(undefined);
  const navigation = useNavigationType();
  useLayoutEffect(() => {
    if (supplierPartyId === previousSupplier.current) return;
    previousSupplier.current = supplierPartyId;
    const list = listRef.current;
    if (navigation === 'POP') {
      if (list === document.activeElement) list?.blur();
    } else if (supplierPartyId !== undefined) list?.focus();
  }, [supplierPartyId, navigation]);
  return listRef;
}

function selectedSupplierName(id: DashboardQuery['supplierPartyId'], overview: CoordinationOverview | undefined): string | null {
  const state = overview?.suppliers.state;
  return state?.kind === 'ready' ? state.data.suppliers.find(({ partyId }) => partyId === id)?.displayName ?? null : null;
}

function StuckList({ ref, data, query, rows, isUpdating, now, isPhone, supplierName, selection, onSearch, onClear, onOpen, showOverdueFilter }: {
  readonly ref: Ref<HTMLElement>;
  readonly data: StuckDashboard;
  readonly query: StuckScope;
  readonly rows: readonly StuckTableRow[];
  readonly isUpdating: boolean;
  readonly now: Date;
  readonly isPhone: boolean;
  readonly supplierName: string | null;
  readonly selection: ReactNode;
  readonly showOverdueFilter: boolean;
  readonly onSearch: SearchHandler;
  readonly onClear: () => void;
  readonly onOpen: (row: StuckTableRow) => void;
}) {
  return <section ref={ref} aria-label="卡点明细" tabIndex={-1} className="stuck-surface stuck-list" style={{ scrollMarginBlockStart: topBar + 12 }}>
    <header className="dashboard-panel-heading dashboard-panel-heading--inset stuck-list__header">
      <div>
        <h2>卡点清单{isUpdating ? '' : `（${formatQuantity(data.total)} 批）`}</h2>
        <p>{isUpdating ? <span role="status">正在更新卡点清单…</span> : <>快照日期 <time dateTime={data.asOf}>{data.asOf}</time></>}</p>
      </div>
      <CauseFilter counts={data.causeCounts} cause={query.cause} onSearch={onSearch} isSupplierScoped={query.supplierPartyId != null} />
    </header>
    <div aria-busy={isUpdating}>
      <BatchFilters kpis={data.kpis} filters={query} onSearch={onSearch} showOverdue={showOverdueFilter} />
      <StuckFilter filters={query} supplierName={supplierName} onClear={onClear} />
      {selection}
      {data.total === 0 && !isUpdating ? <p className="stuck-list__empty">当前筛选没有卡点</p> : (
        <StuckTable rows={rows} page={data.page} pageSize={data.pageSize} asOf={data.asOf}
          total={data.total} isUpdating={isUpdating} now={now} onSearch={onSearch} isPhone={isPhone} onOpen={onOpen} />
      )}
    </div>
  </section>;
}

function BatchFilters(props: {
  readonly kpis: StuckDashboard['kpis'];
  readonly filters: StuckScope;
  readonly onSearch: SearchHandler;
  readonly showOverdue: boolean;
}) {
  const options = BATCH_FILTERS.filter(({ key }) => props.showOverdue || key !== 'overdue');
  return <div role="group" aria-label="卡点批次筛选" className="stuck-batch-filters">
    {options.map(({ key, label, filters }) => <button key={key} type="button"
      aria-pressed={sameBatchFilters(filters, props.filters)} onClick={() => props.onSearch({ ...filters, page: 1 })}>
      {label}{key === 'openBatches' ? null : <span>{formatQuantity(props.kpis[key])} 批</span>}
    </button>)}
  </div>;
}

function sameBatchFilters(left: StuckFilters, right: StuckFilters): boolean {
  return left.stage === right.stage && left.bucket === right.bucket && left.cause === right.cause && left.card === right.card;
}

function DwellTable(props: {
  readonly dwell: StuckView['dwell'];
  readonly onSearch: SearchHandler;
}) {
  return (
    <section className="stuck-surface stuck-dwell" aria-labelledby="stuck-dwell-heading">
      <header className="dashboard-panel-heading">
        <h2 id="stuck-dwell-heading">阶段停留</h2>
        <p>选择批次数筛选清单</p>
      </header>
      <table aria-label="各批次阶段停留天数分布">
        <thead><tr><th scope="col">阶段</th>{STUCK_BUCKETS.map((bucket) => <th key={bucket} scope="col">{bucket} 天</th>)}</tr></thead>
        <tbody>{props.dwell.map((row) => <tr key={row.stage}>
          <th scope="row">{row.label}</th>
          {row.blocks.map(({ bucket, count, isActive }) => <td key={bucket}>
            {count === 0 ? <span className="stuck-dwell__zero">0</span> : <button type="button" aria-pressed={isActive}
              aria-label={`${row.label} ${bucket} 天 ${formatQuantity(count)} 批`}
              onClick={() => props.onSearch({ ...CLEAR_BATCH_FILTERS, stage: row.stage, bucket, page: 1 })}>{formatQuantity(count)}</button>}
          </td>)}
        </tr>)}</tbody>
      </table>
    </section>
  );
}

function StuckFilter(props: { readonly filters: StuckScope; readonly supplierName: string | null; readonly onClear: () => void }) {
  if (props.filters.supplierPartyId == null && sameBatchFilters(props.filters, CLEAR_BATCH_FILTERS)) return null;
  return (
    <div className="stuck-list__filter">
      <span className="stuck-badge">当前筛选 {filterText(props.filters, props.supplierName)}</span>
      <button className="stuck-link" type="button" onClick={props.onClear}>显示全部</button>
    </div>
  );
}

function filterText(input: StuckScope, supplierName: string | null): string {
  const stage = input.stage === null ? '' : batchStatusLabel(input.stage);
  const bucket = input.bucket === null ? '' : `${input.bucket} 天`;
  const cause = input.cause === null ? '' : CAUSE_LABEL[input.cause];
  const supplier = input.supplierPartyId == null ? '' : `供应商 ${supplierName ?? '已选主体'}`;
  const card = input.card === null ? undefined : BATCH_FILTERS.find(({ filters }) => filters.card === input.card)?.label;
  return [card, supplier, stage, bucket, cause].filter(Boolean).join(' · ');
}

function StuckTable(props: {
  readonly rows: readonly StuckTableRow[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly isUpdating: boolean;
  readonly asOf: string;
  readonly isPhone: boolean;
  readonly now: Date;
  readonly onSearch: SearchHandler;
  readonly onOpen: (row: StuckTableRow) => void;
}) {
  const { isPhone } = props;
  return (
    <Table<StuckTableRow>
      size="small"
      loading={{ spinning: props.isUpdating, delay: 200 }}
      pagination={{
        current: props.page,
        pageSize: props.pageSize,
        total: props.total,
        hideOnSinglePage: true,
        showSizeChanger: false,
        disabled: props.isUpdating,
        onChange: (page) => props.onSearch({ page }),
      }}
      rowKey="batchId"
      columns={stuckColumns({ now: props.now, asOf: props.asOf, isPhone, isUpdating: props.isUpdating, onOpen: props.onOpen })}
      dataSource={[...props.rows]}
      {...(isPhone ? {} : { scroll: { x: 'max-content' as const }, sticky: { offsetHeader: topBar } })}
    />
  );
}

function stuckColumns(input: {
  readonly now: Date; readonly asOf: string; readonly isPhone: boolean; readonly isUpdating: boolean;
  readonly onOpen: (row: StuckTableRow) => void;
}): TableColumnType<StuckTableRow>[] {
  const openBatch = (row: StuckTableRow) => {
    const batch = row.batchSeq === undefined ? '' : `第 ${row.batchSeq} 批`;
    const label = ['查看卡点明细', row.po === EM_DASH ? row.name : row.po, batch].filter(Boolean).join(' ');
    return (
      <button id={stuckTriggerId(row.batchId)} className="stuck-link stuck-list__batch" type="button" aria-label={label} aria-haspopup="dialog"
        disabled={input.isUpdating}
        onClick={() => input.onOpen(row)}>
        <span>{row.po === EM_DASH ? '查看' : row.po}</span>
        {batch === '' ? null : <small>{batch}</small>}
        <ArrowUpRight aria-hidden="true" size={12} />
      </button>
    );
  };
  const renderConfirmed = (value: string) => <ConfirmedDate value={value} now={input.now} asOf={input.asOf} />;
  if (input.isPhone) return mobileStuckColumns({ openBatch, renderConfirmed });
  return [
    textColumn('阶段', 'stageLabel'),
    {
      title: '卡了',
      dataIndex: 'daysInStage',
      align: 'right',
      render: (value: number) => (
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>{value}</span>
      ),
    },
    { title: '单号', rowScope: 'row', render: (_value, row) => openBatch(row) },
    textColumn('品名', 'name'),
    textColumn('等待方', 'waiting'),
    textColumn('负责人', 'owner'),
    {
      title: '确认到货',
      dataIndex: 'confirmed',
      render: renderConfirmed,
    },
  ];
}

function textColumn(title: string, dataIndex: TextKey): TableColumnType<StuckTableRow> {
  return { title, dataIndex, render: (value: string) => <DashText value={value} /> };
}

function DashText(props: { readonly value: string }) {
  return (
    <span className={props.value === EM_DASH ? 'stuck-muted' : undefined}>{props.value}</span>
  );
}

function ConfirmedDate({ value, now, asOf }: { readonly value: string; readonly now: Date; readonly asOf: string }) {
  if (value === EM_DASH) return <DashText value={value} />;
  return <span className={value < asOf ? 'stuck-overdue' : undefined}>
    <time dateTime={value}>{formatTableDate({ iso: value, now })}</time>{value < asOf ? ' · 逾期' : null}
  </span>;
}
