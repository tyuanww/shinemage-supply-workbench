import { Alert, Drawer } from 'antd';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import type { StuckDashboard, StuckItem } from '@sw/contracts';
import { EM_DASH, STUCK_BATCH_PARAM, STUCK_RETURN_PARAM, stuckOrderFocus, stuckReturnAddress, type StuckTableRow } from '../../features/performance/index.js';
import { useCan } from '../../shared/actor.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { formatQuantity, formatTableDate } from '../../shared/ui/format.js';
import { drawerWidth } from '../../theme/tokens.js';
import { CAUSE_LABEL } from './cause-filter.js';

const WAITING_REASON = {
  supplier_date: '跟进确认交期',
  supplier_shipment: '等工厂发货',
  internal_note: '等回单',
  internal_review: '待核实物记录',
  receiver_arrival: '等收货',
} satisfies Record<NonNullable<StuckItem['waitingOn']['reason']>, string>;

export function stuckTriggerId(batchId: string) {
  return `stuck-batch:${batchId}`;
}

export function useStuckSelection({ list, requestedPage, displayedPage }: {
  readonly list: RefObject<HTMLElement | null>;
  readonly requestedPage: number;
  readonly displayedPage: number | undefined;
}) {
  const [params, setParams] = useSearchParams();
  const batchId = params.get(STUCK_BATCH_PARAM);
  const dismissed = useRef<string | null>(null);
  useEffect(() => {
    const prior = dismissed.current;
    dismissed.current = null;
    if (prior === null || batchId !== null) return;
    const frame = window.requestAnimationFrame(() => (document.getElementById(stuckTriggerId(prior)) ?? list.current)?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [batchId, list]);
  useEffect(() => {
    if (batchId === null || displayedPage === undefined || displayedPage === requestedPage) return;
    const next = new URLSearchParams(params);
    setStuckPage(next, displayedPage);
    setParams(next, { replace: true, preventScrollReset: true });
  }, [batchId, displayedPage, params, requestedPage, setParams]);
  return { batchId, select(id: string | null, displayedPage?: number) {
    if (id === null) dismissed.current = batchId;
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      if (id === null) next.delete(STUCK_BATCH_PARAM);
      else next.set(STUCK_BATCH_PARAM, id);
      if (displayedPage !== undefined) setStuckPage(next, displayedPage);
      return next;
    }, { replace: true, preventScrollReset: true });
  } };
}

function setStuckPage(params: URLSearchParams, page: number) {
  if (page === 1) params.delete('page');
  else params.set('page', String(page));
}

export function StuckSelection({ batchId, data, rows, now, isUpdating, listRef, onClose }: {
  readonly batchId: string | null; readonly data: StuckDashboard; readonly rows: readonly StuckTableRow[];
  readonly now: Date; readonly isUpdating: boolean; readonly listRef: RefObject<HTMLElement | null>; readonly onClose: () => void;
}) {
  const item = data.items.find((candidate) => candidate.batchId === batchId);
  const row = rows.find((candidate) => candidate.batchId === batchId);
  const isMissing = !isUpdating && batchId !== null && (item === undefined || row === undefined);
  useEffect(() => { if (isMissing) listRef.current?.focus(); }, [isMissing, listRef]);
  if (isUpdating || batchId === null) return null;
  if (item === undefined || row === undefined) return <Alert type="info" title="原批次已不在当前卡点清单，原筛选已保留。"
    action={<button type="button" className="stuck-link" onClick={onClose}>关闭提示</button>} />;
  return <StuckDetails key={batchId} item={item} row={row} now={now} onClose={onClose} />;
}

function StuckDetails({ item, row, now, onClose }: {
  readonly item: StuckItem; readonly row: StuckTableRow; readonly now: Date; readonly onClose: () => void;
}) {
  const canReadLine = useCan('data.read');
  const [isShown, setShown] = useState(false);
  useDetailReturnFocus(isShown, { allowContainerFocus: true });
  const signals = stuckSignals(item);
  const date = row.confirmed === EM_DASH ? EM_DASH : formatTableDate({ iso: row.confirmed, now });
  const waiting = item.waitingOn.reason === undefined ? row.waiting : `${row.waiting}（${WAITING_REASON[item.waitingOn.reason]}）`;
  return <Drawer open title="卡点批次明细" size={`min(${drawerWidth}px, 100vw)`} onClose={onClose}
    afterOpenChange={setShown} focusable={{ trap: true, focusTriggerAfterClose: false }}>
    <div className="stuck-detail">
      <section className="stuck-surface">
        <h2>{row.name}</h2>
        <dl>
          <div><dt>采购单</dt><dd>{row.po}</dd></div>
          <div><dt>要货批次</dt><dd>{row.batchSeq === undefined ? row.batchId : `第 ${row.batchSeq} 批`}</dd></div>
        </dl>
        {canReadLine && item.orderLineId !== undefined ? <StuckOrderLink lineId={item.orderLineId} batchId={item.batchId} /> : null}
      </section>
      <section className="stuck-surface">
        <h2>当前卡点</h2>
        <dl>
          <div><dt>阶段</dt><dd>{row.stageLabel} · 停留 {row.daysInStage} 天</dd></div>
          <div><dt>交付等待方</dt><dd>{waiting}</dd></div>
          <div><dt>内部负责人</dt><dd>{row.owner}</dd></div>
          <div><dt>确认到货</dt><dd>{date}</dd></div>
        </dl>
      </section>
      <section className="stuck-surface">
        <h2>批次实物数量</h2>
        <BatchQuantities fulfillment={item.fulfillment} />
      </section>
      {signals.length === 0 ? null : <section className="stuck-surface">
        <h2>关联与异常</h2>
        <ul className="stuck-detail__chips">{signals.map((label) => <li className="stuck-badge" key={label}>{label}</li>)}</ul>
      </section>}
    </div>
  </Drawer>;
}

function StuckOrderLink({ lineId, batchId }: { readonly lineId: string; readonly batchId: string }) {
  const { search } = useLocation();
  const from = stuckReturnAddress(search);
  const link = useDetailFocusLink(from ?? '/dashboard', stuckOrderFocus(batchId));
  const params = new URLSearchParams({ focusBatch: batchId });
  if (from !== null) params.set(STUCK_RETURN_PARAM, search.slice(1));
  return <Link className="stuck-link" to={`/lines/${encodeURIComponent(lineId)}?${params}`} {...link}>核对本批记录</Link>;
}

function BatchQuantities({ fulfillment }: { readonly fulfillment: StuckItem['fulfillment'] }) {
  const unit = fulfillment?.unit;
  const quantities = [
    { label: '未发', value: fulfillment?.unshippedQty },
    { label: '在途', value: fulfillment?.inTransitQty },
    { label: '实收', value: fulfillment?.receivedQty },
  ];
  return <>
    <dl className="stuck-detail__quantities">
      {quantities.map(({ label, value }) => <div key={label}><dt>{label}</dt>{' '}
        <dd>{value == null || unit == null ? EM_DASH : `${formatQuantity(value)} ${unit}`}</dd>
      </div>)}
    </dl>
    {unit == null || quantities.some(({ value }) => value == null) ? <p className="stuck-muted">数量待核</p> : null}
  </>;
}

function stuckSignals(item: StuckItem): string[] {
  return [
    !item.factoryLinked && CAUSE_LABEL.missing_factory,
    item.factoryUnlinked && CAUSE_LABEL.factory_demand_unlinked,
    item.exceptionOpen && CAUSE_LABEL.exception_open,
    item.supplierAliasPending && CAUSE_LABEL.supplier_pending,
    item.bomMissing && CAUSE_LABEL.bom_missing,
  ].filter((label) => label !== false);
}
