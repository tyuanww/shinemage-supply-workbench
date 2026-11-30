import { Button, Table, type TableColumnsType, type TablePaginationConfig, type TableProps } from 'antd';
import { ArrowRight, ChevronDown, CircleAlert, PackageSearch } from 'lucide-react';
import { cloneElement, isValidElement, type ComponentPropsWithoutRef, type Key, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useCan } from '../../shared/actor.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { tablePagination } from '../../shared/ui/pagination.js';
import { useDeliveryDetailLinks, type ProgressOrderLinkProps } from './delivery-detail-link.js';
import { ProgressNextAction } from './progress-material-risk.js';
import { ProgressNote } from './progress-note.js';
import { progressOrderRef, StoreOrderDetails } from './store-order.js';
import { storeLabels } from './store-query.js';
import type { ProgressData } from './progress-load.js';
import type { DeliveryOrder } from './delivery-workspace-model.js';

type DeliveryResultsProps = {
  readonly orders: readonly DeliveryOrder[];
  readonly data: ProgressData;
  readonly search: string;
  readonly isLoaded: boolean;
  readonly error: string;
  readonly retry: () => void;
  readonly notes: Readonly<Record<string, string>>;
  readonly page: number;
  readonly pageSize: number;
  readonly setPage: (page: number) => void;
  readonly setPageSize: (size: number) => void;
  readonly expanded: readonly string[];
  readonly setExpanded: (ids: readonly Key[]) => void;
  readonly hasFilters: boolean;
  readonly showRequiredBatches: boolean;
};

export function DeliveryResults(props: DeliveryResultsProps) {
  if (!props.isLoaded) return <div className="delivery-empty" aria-busy="true"><span>正在读取店铺交付…</span></div>;
  if (props.error !== '' && props.data.rows.length === 0) return <div className="delivery-empty" role="alert">
    <CircleAlert size={24} aria-hidden="true" />
    <strong>店铺交付没有读出来</strong>
    <span>{props.error}</span>
    <button type="button" className="delivery-outline-action" onClick={props.retry}>重试</button>
  </div>;
  return <>
    {props.error === '' ? null : <DeliveryReadNotice message={props.error} onRetry={props.retry} />}
    {props.data.actionNotice === '' || props.data.rows.length === 0 ? null : <DeliveryReadNotice message={props.data.actionNotice} onRetry={props.retry} />}
    {props.orders.length === 0 ? <DeliveryEmpty hasFilters={props.hasFilters} /> : <DeliveryResultTable {...props} />}
  </>;
}

function DeliveryEmpty({ hasFilters }: { readonly hasFilters: boolean }) {
  const canReadImports = useCan('imports.read');
  return <div className="delivery-empty">
    <PackageSearch size={26} aria-hidden="true" />
    <span>{hasFilters ? '当前条件下没有匹配的订单行。' : '所选范围没有进行中的成品订单行。'}</span>
    {!hasFilters && canReadImports ? <Link className="delivery-outline-action" to="/imports">去导入 <ArrowRight size={15} aria-hidden="true" /></Link> : null}
  </div>;
}

const tableComponents = {
  table: (props: ComponentPropsWithoutRef<'table'>) => <table {...props} role="table" aria-label="成品交付订单行" />,
  body: {
    wrapper: (props: ComponentPropsWithoutRef<'tbody'>) => <tbody {...props} role="rowgroup" />,
    row: (props: ComponentPropsWithoutRef<'tr'>) => <tr {...props} role="row" />,
    cell: (props: ComponentPropsWithoutRef<'td'> & Pick<ComponentPropsWithoutRef<'th'>, 'scope'>) =>
      props.scope === 'row' ? <th {...props} role="rowheader" /> : <td {...props} role="cell" />,
  },
} satisfies NonNullable<TableProps<DeliveryOrder>['components']>;

type DeliveryTableProps = Pick<DeliveryResultsProps, 'orders' | 'page' | 'pageSize' | 'setPage' | 'setPageSize'
  | 'search' | 'notes' | 'expanded' | 'setExpanded' | 'showRequiredBatches'>;

function DeliveryResultTable(props: DeliveryTableProps) {
  const columns = useDeliveryColumns(props);
  return <Table<DeliveryOrder> className="delivery-table" size="small" tableLayout="fixed" components={tableComponents}
    dataSource={props.orders} columns={columns} rowKey={({ line }) => line.id}
    rowClassName={({ line }) => props.expanded.includes(line.id) ? 'delivery-order-row delivery-order-open' : 'delivery-order-row'}
    expandable={{
      showExpandColumn: false,
      expandedRowKeys: props.expanded,
      expandedRowClassName: 'delivery-expanded-row',
      expandedRowRender: (order) => props.expanded.includes(order.line.id) ? <DeliverySources order={order} search={props.search} /> : null,
    }}
    pagination={deliveryTablePagination(props)}
  />;
}

function deliveryTablePagination({ page, pageSize, orders, setPage, setPageSize }: DeliveryTableProps): TablePaginationConfig {
  return {
    ...tablePagination({ page, pageSize, total: orders.length, showTotal: false, onChange: setPage, onSizeChange: setPageSize }),
    size: 'small',
    showLessItems: true,
    showSizeChanger: { 'aria-label': '每页行数', showSearch: false, virtual: false },
    itemRender: (...args) => {
      const [, type, element] = args;
      const label = type === 'prev' ? '上一页' : type === 'next' ? '下一页' : undefined;
      return label !== undefined && isValidElement<{ 'aria-label': string }>(element)
        ? cloneElement(element, { 'aria-label': label }) : element;
    },
  };
}

type DeliveryEntry = { readonly action: 'order' | 'batch' | 'overdue' | 'note'; readonly focusBatch?: string };

function useDeliveryColumns(props: DeliveryTableProps): TableColumnsType<DeliveryOrder> {
  const detailLink = useDeliveryDetailLinks();
  const link = ({ line }: DeliveryOrder, { action, focusBatch }: DeliveryEntry) => detailLink({
    id: line.id, search: props.search, store: line.storeProgress?.store, focusBatch,
    focusKey: JSON.stringify(['delivery', action, line.id, focusBatch ?? null]),
  });
  return [
    { title: '采购单 / 商品', key: 'identity', width: '24%', rowScope: 'row',
      render: (_, order) => <DeliveryIdentity order={order} detailLink={link(order, { action: 'order' })} /> },
    { title: '需求日 / 确认到货日', key: 'dates', width: '18%', className: 'delivery-date-cell',
      render: (_, order) => <DeliveryDates order={order} showRequiredBatches={props.showRequiredBatches}
        batchLink={(action, focusBatch) => link(order, { action, focusBatch })} /> },
    { title: '交付进展', key: 'stage', width: '18%', render: (_, order) => <DeliveryStage order={order} /> },
    { title: '下一批实收 / 在途', key: 'quantity', className: 'delivery-quantity-cell', align: 'right',
      render: (_, { quantities }) => <>
        <span className="delivery-cell-line"><span className="delivery-field-name">实收</span> {batchQuantity(quantities, 'receivedQty')}</span>
        <span className="delivery-cell-line"><span className="delivery-field-name">在途</span> {batchQuantity(quantities, 'inTransitQty')}</span>
      </> },
    { title: '负责人 / 供应商', key: 'owner', render: (_, { line, row }) => <>
      <span className="delivery-owner">{line.buyer?.name ?? '未分配'}</span>
      <span className="delivery-subtext">{row.supplierLabel}</span>
    </> },
    { title: '操作', key: 'actions', width: '14%', className: 'delivery-actions-cell',
      render: (_, order) => {
        const { id } = order.line;
        const isExpanded = props.expanded.includes(id);
        return <>
          <Button type="text" size="small" className="delivery-expand" icon={<ChevronDown size={16} aria-hidden="true" />}
            aria-expanded={isExpanded} aria-controls={isExpanded ? sourcesId(id) : undefined}
            aria-describedby={link(order, { action: 'order' }).id}
            onClick={() => props.setExpanded(isExpanded ? props.expanded.filter((key) => key !== id) : [...props.expanded, id])}>
            {isExpanded ? '收起来源' : '展开来源'}
          </Button>
          <div className="delivery-order-note"><ProgressNote link={link(order, { action: 'note' })} saved={props.notes[id]} /></div>
        </>;
      } },
  ];
}

function DeliveryReadNotice({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return <div className="delivery-read-notice" role="alert">
    <CircleAlert size={16} aria-hidden="true" />
    <span>{message}</span>
    <button type="button" className="delivery-quiet-action" onClick={onRetry}>重试</button>
  </div>;
}

function DeliveryIdentity({ order: { row, line }, detailLink }: { readonly order: DeliveryOrder; readonly detailLink: ProgressOrderLinkProps }) {
  const store = line.storeProgress?.store;
  return <>
    <Link className="delivery-order-link" {...detailLink}>
      <span className="delivery-po-mobile">{row.po} </span>{row.title}
    </Link>
    <span className="delivery-subtext delivery-po-desktop">{row.po}</span>
    <span className="delivery-subtext delivery-store">{store === undefined || store === 'unassigned' ? '店铺待核' : storeLabels[store]} · {progressOrderRef(line)}</span>
  </>;
}

function DeliveryDates({ order: { line, row, requiredBatches }, batchLink, showRequiredBatches }: {
  readonly order: DeliveryOrder;
  readonly batchLink: (action: 'batch' | 'overdue', focusBatch: string) => ProgressOrderLinkProps;
  readonly showRequiredBatches: boolean;
}) {
  const due = line.nextDue;
  const confirmed = due?.dateBuyerConfirmed ?? null;
  const confirmation = due === null ? <DeliveryDate date={null} />
    : <Link {...batchLink(row.arrival.kind === 'overdue' ? 'overdue' : 'batch', due.batchId)}
        aria-label={row.arrival.kind === 'overdue' ? `查看逾期批次，采购确认到货日 ${confirmed}` : undefined}>
      {confirmed === null ? '批次待确认' : <DeliveryDate date={confirmed} />}
    </Link>;
  const pending = showRequiredBatches ? requiredBatches.filter(({ batchId }) => batchId !== due?.batchId) : [];
  return <>
    <span className="delivery-cell-line"><span className="delivery-field-name">需求</span> <DeliveryDate date={due?.dateFactoryRequired ?? null} /></span>
    <span className="delivery-cell-line"><span className="delivery-field-name">确认</span> {confirmation}</span>
    {pending.map((batch) => <span className="delivery-cell-line" key={batch.batchId}>
      <span className="delivery-field-name">{batch.seq === null ? '其他批次需求' : `第 ${batch.seq} 批需求`}</span>
      <DeliveryDate date={batch.dateFactoryRequired} />
      <Link {...batchLink('batch', batch.batchId)} aria-label={batch.seq === null ? '核对待确认批次' : `核对第 ${batch.seq} 批，采购确认到货日待填`}>确认日待填</Link>
    </span>)}
  </>;
}

function DeliveryStage({ order }: { readonly order: DeliveryOrder }) {
  const { row } = order;
  return <>
    <DeliveryStatus order={order} />
    <span className="delivery-subtext">{row.stageLabel} · 停留 {row.dayText}</span>
    {row.nextLabel === null && row.materialRisks.length === 0 ? null : <div className="delivery-subtext"><ProgressNextAction row={row} /></div>}
  </>;
}

function sourcesId(lineId: string) {
  return `delivery-sources-${lineId}`;
}

function DeliverySources({ order: { line, quantities }, search }: {
  readonly order: DeliveryOrder;
  readonly search: string;
}) {
  return <div className="delivery-source-panel" id={sourcesId(line.id)}>
    {quantities === undefined ? null : <div className="delivery-batch-proof">
      <strong>{quantities.seq === null ? '下一到货批次' : `第 ${quantities.seq} 批`}</strong>
      <span>未发 {batchQuantity(quantities, 'unshippedQty')}</span>
      <span>在途 {batchQuantity(quantities, 'inTransitQty')}</span>
      <span>仓库实收 {batchQuantity(quantities, 'receivedQty')}</span>
    </div>}
    {line.storeProgress === undefined ? <p className="delivery-subtext">暂无已关联的店铺来源。</p>
      : <StoreOrderDetails line={line} search={search} />}
  </div>;
}

function DeliveryDate({ date }: { readonly date: string | null }) {
  return date === null ? <span className="delivery-subtext">未填写</span> : <time dateTime={date}>{date}</time>;
}

function DeliveryStatus({ order }: { readonly order: DeliveryOrder }) {
  const { row, line, views, isCompletionUnverified } = order;
  const isLate = views.includes('late');
  const hasBatch = line.nextDue !== null;
  const isConfirmed = row.arrival.kind === 'dated' && !isLate && !isCompletionUnverified;
  const missingLabel = hasBatch ? '确认日待填' : '待建批次';
  return <div className="delivery-badges">
    {row.arrival.kind === 'overdue' ? <DeliveryBadge tone="danger">逾期未到</DeliveryBadge> : null}
    {isLate ? <DeliveryBadge tone="warning">确认日晚于需求</DeliveryBadge> : null}
    {isCompletionUnverified ? <DeliveryBadge tone="warning">完成待核</DeliveryBadge> : null}
    {isConfirmed ? <DeliveryBadge tone="info">采购已确认</DeliveryBadge> : null}
    {row.arrival.kind === 'missing' && !isCompletionUnverified ? <DeliveryBadge tone="neutral">{missingLabel}</DeliveryBadge> : null}
  </div>;
}

function DeliveryBadge({ tone, children }: { readonly tone: 'danger' | 'warning' | 'info' | 'neutral'; readonly children: ReactNode }) {
  return <span className="delivery-badge" data-tone={tone}>{children}</span>;
}

function batchQuantity(facts: DeliveryOrder['quantities'], key: 'inTransitQty' | 'receivedQty' | 'unshippedQty') {
  const amount = facts?.[key];
  return amount == null ? <span className="delivery-subtext">待核</span> : `${formatQuantity(amount)} ${facts?.unit ?? ''}`;
}
