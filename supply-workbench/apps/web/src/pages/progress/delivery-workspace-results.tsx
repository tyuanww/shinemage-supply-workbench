import { ArrowRight, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, PackageSearch } from 'lucide-react';
import { Fragment, type Key, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useCan } from '../../shared/actor.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { PAGE_SIZE_OPTIONS } from '../../shared/ui/pagination.js';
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
  const lastPage = Math.max(1, Math.ceil(props.orders.length / props.pageSize));
  const page = Math.min(props.page, lastPage);
  const start = (page - 1) * props.pageSize;
  const visible = props.orders.slice(start, start + props.pageSize);
  return <>
    {props.error === '' ? null : <DeliveryReadNotice message={props.error} onRetry={props.retry} />}
    {props.data.actionNotice === '' || props.data.rows.length === 0 ? null : <DeliveryReadNotice message={props.data.actionNotice} onRetry={props.retry} />}
    {visible.length === 0 ? <DeliveryEmpty hasFilters={props.hasFilters} /> : <DeliveryResultTable {...props} visible={visible} />}
    {props.orders.length === 0 ? null : <DeliveryPagination {...props} page={page} lastPage={lastPage} />}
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

function DeliveryResultTable(props: Pick<DeliveryResultsProps, 'search' | 'notes' | 'expanded' | 'setExpanded' | 'showRequiredBatches'> & {
  readonly visible: readonly DeliveryOrder[];
}) {
  return <div className="delivery-table-container">
    <table className="delivery-table" role="table" aria-label="成品交付订单行">
      <thead role="rowgroup"><tr role="row">
        <th scope="col">采购单 / 商品</th>
        <th scope="col">需求日 / 确认到货日</th>
        <th scope="col">交付进展</th>
        <th scope="col">下一批实收 / 在途</th>
        <th scope="col">负责人 / 供应商</th>
        <th scope="col">操作</th>
      </tr></thead>
      <tbody role="rowgroup">{props.visible.map((order) => {
        const id = order.line.id;
        const isExpanded = props.expanded.includes(id);
        return <DeliveryResultRow key={id} order={order} search={props.search} note={props.notes[id]}
          showRequiredBatches={props.showRequiredBatches}
          isExpanded={isExpanded} onToggle={() => props.setExpanded(isExpanded ? props.expanded.filter((key) => key !== id) : [...props.expanded, id])} />;
      })}</tbody>
    </table>
  </div>;
}

function DeliveryPagination(props: Pick<DeliveryResultsProps, 'page' | 'pageSize' | 'setPage' | 'setPageSize'> & { readonly lastPage: number }) {
  const { page, lastPage } = props;
  return <div className="delivery-pagination" aria-label="订单分页" role="group">
    <label>每页 <select aria-label="每页行数" value={props.pageSize} onChange={(event) => props.setPageSize(Number(event.currentTarget.value))}>
      {PAGE_SIZE_OPTIONS.map((size) => <option key={size} value={size}>{size} 行</option>)}
    </select></label>
    <div>
      <button type="button" className="delivery-icon-action" aria-label="上一页" disabled={page <= 1} onClick={() => props.setPage(page - 1)}>
        <ChevronLeft size={18} aria-hidden="true" />
      </button>
      <span>第 {page} / {lastPage} 页</span>
      <button type="button" className="delivery-icon-action" aria-label="下一页" disabled={page >= lastPage} onClick={() => props.setPage(page + 1)}>
        <ChevronRight size={18} aria-hidden="true" />
      </button>
    </div>
  </div>;
}

function DeliveryReadNotice({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return <div className="delivery-read-notice" role="alert">
    <CircleAlert size={16} aria-hidden="true" />
    <span>{message}</span>
    <button type="button" className="delivery-quiet-action" onClick={onRetry}>重试</button>
  </div>;
}

type DeliveryResultRowProps = {
  readonly order: DeliveryOrder;
  readonly search: string;
  readonly note: string | undefined;
  readonly isExpanded: boolean;
  readonly onToggle: () => void;
  readonly showRequiredBatches: boolean;
};

function DeliveryResultRow({ order, search, note, isExpanded, onToggle, showRequiredBatches }: DeliveryResultRowProps) {
  const { line, row, quantities } = order;
  const detailLink = useDeliveryDetailLinks();
  const store = line.storeProgress?.store;
  const link = (action: 'order' | 'batch' | 'overdue' | 'note', focusBatch?: string) => detailLink({
    id: line.id, search, store, focusBatch, focusKey: JSON.stringify(['delivery', action, line.id, focusBatch ?? null]),
  });
  const sectionId = `delivery-sources-${line.id}`;
  const due = line.nextDue;
  const batchLink = due === null ? undefined : link(row.arrival.kind === 'overdue' ? 'overdue' : 'batch', due.batchId);
  return <Fragment>
    <tr role="row" className="delivery-order-row" data-row-key={line.id} data-expanded={isExpanded}>
      <DeliveryIdentity order={order} detailLink={link('order')} />
      <DeliveryDates order={order} batchLink={batchLink}
        pendingLinks={showRequiredBatches ? order.requiredBatches.filter(({ batchId }) => batchId !== due?.batchId)
          .map((batch) => ({ batch, link: link('batch', batch.batchId) })) : []} />
      <DeliveryStage order={order} />
      <td role="cell" className="delivery-quantity-cell">
        <span className="delivery-cell-line"><span className="delivery-field-name">实收</span> {batchQuantity(quantities, 'receivedQty')}</span>
        <span className="delivery-cell-line"><span className="delivery-field-name">在途</span> {batchQuantity(quantities, 'inTransitQty')}</span>
      </td>
      <td role="cell" className="delivery-owner-cell">
        <span className="delivery-owner">{line.buyer?.name ?? '未分配'}</span>
        <span className="delivery-subtext">{row.supplierLabel}</span>
      </td>
      <td role="cell" className="delivery-actions-cell">
        <button type="button" className="delivery-outline-action delivery-expand" aria-expanded={isExpanded}
          aria-controls={isExpanded ? sectionId : undefined} onClick={onToggle}>
          <ChevronDown size={16} aria-hidden="true" /> {isExpanded ? '收起来源' : '展开来源'}
        </button>
        <div className="delivery-order-note"><ProgressNote link={link('note')} saved={note} /></div>
      </td>
    </tr>
    {isExpanded ? <DeliverySources order={order} search={search} sectionId={sectionId} /> : null}
  </Fragment>;
}

function DeliveryIdentity({ order: { row, line }, detailLink }: { readonly order: DeliveryOrder; readonly detailLink: ProgressOrderLinkProps }) {
  const store = line.storeProgress?.store;
  return <th scope="row" role="rowheader">
    <Link className="delivery-order-link" {...detailLink}>
      <span className="delivery-po-mobile">{row.po} </span>{row.title}
    </Link>
    <span className="delivery-subtext delivery-po-desktop">{row.po}</span>
    <span className="delivery-subtext delivery-store">{store === undefined || store === 'unassigned' ? '店铺待核' : storeLabels[store]} · {progressOrderRef(line)}</span>
  </th>;
}

function DeliveryDates({ order: { line, row }, batchLink, pendingLinks }: {
  readonly order: DeliveryOrder;
  readonly batchLink: ProgressOrderLinkProps | undefined;
  readonly pendingLinks: readonly { readonly batch: DeliveryOrder['requiredBatches'][number]; readonly link: ProgressOrderLinkProps }[];
}) {
  const due = line.nextDue;
  const confirmed = due?.dateBuyerConfirmed ?? null;
  const confirmation = batchLink === undefined ? <DeliveryDate date={null} />
    : <Link {...batchLink} aria-label={row.arrival.kind === 'overdue' ? `查看逾期批次，采购确认到货日 ${confirmed}` : undefined}>
      {confirmed === null ? '批次待确认' : <DeliveryDate date={confirmed} />}
    </Link>;
  return <td role="cell" className="delivery-date-cell">
    <span className="delivery-cell-line"><span className="delivery-field-name">需求</span> <DeliveryDate date={due?.dateFactoryRequired ?? null} /></span>
    <span className="delivery-cell-line"><span className="delivery-field-name">确认</span> {confirmation}</span>
    {pendingLinks.map(({ batch, link }) => <span className="delivery-cell-line" key={batch.batchId}>
      <span className="delivery-field-name">{batch.seq === null ? '其他批次需求' : `第 ${batch.seq} 批需求`}</span>
      <DeliveryDate date={batch.dateFactoryRequired} />
      <Link {...link} aria-label={batch.seq === null ? '核对待确认批次' : `核对第 ${batch.seq} 批，采购确认到货日待填`}>确认日待填</Link>
    </span>)}
  </td>;
}

function DeliveryStage({ order }: { readonly order: DeliveryOrder }) {
  const { row } = order;
  return <td role="cell" className="delivery-state-cell">
    <DeliveryStatus order={order} />
    <span className="delivery-subtext">{row.stageLabel} · 停留 {row.dayText}</span>
    {row.nextLabel === null && row.materialRisks.length === 0 ? null : <div className="delivery-subtext"><ProgressNextAction row={row} /></div>}
  </td>;
}

function DeliverySources({ order: { line, quantities }, search, sectionId }: {
  readonly order: DeliveryOrder;
  readonly search: string;
  readonly sectionId: string;
}) {
  return <tr role="row" className="delivery-expanded-row">
    <td role="cell" colSpan={6} id={sectionId}>
      {quantities === undefined ? null : <div className="delivery-batch-proof">
        <strong>{quantities.seq === null ? '下一到货批次' : `第 ${quantities.seq} 批`}</strong>
        <span>未发 {batchQuantity(quantities, 'unshippedQty')}</span>
        <span>在途 {batchQuantity(quantities, 'inTransitQty')}</span>
        <span>仓库实收 {batchQuantity(quantities, 'receivedQty')}</span>
      </div>}
      {line.storeProgress === undefined ? <p className="delivery-subtext">暂无已关联的店铺来源。</p>
        : <StoreOrderDetails line={line} search={search} />}
    </td>
  </tr>;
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
