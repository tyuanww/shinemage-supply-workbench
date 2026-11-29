import { useEffect, useRef, useState } from 'react';
import { Alert, Button, Drawer, Skeleton, Typography } from 'antd';
import { batchStatusLabel, followUpKindLabel, isOpenBatch, laneLabel, lineStageLabel, type OrderLineId } from '@sw/domain';
import { ProcurementStoreSchema, type LineTimeline, type OrderLineDetail, type ProcurementStore } from '@sw/contracts';
import { failureText, read, readFailureOf } from '../../../shared/api/reads.js';
import { drawerWide } from '../../../theme/tokens.js';
import { DetailTimeline, followUpSubject } from '../detail/DetailTimeline.js';
import { LineDetailLink } from '../detail/desk-navigation.js';
import { useImportLineMember } from '../detail/import-detail-verification.js';
import { BatchDeliveryDates, BatchDeliveryQuantities, LineDate, LineFact, lineQuantity } from '../detail/line-facts.js';
import './follow-up-preview.css';

export type FollowUpPreviewDrawerProps = {
  readonly lineId: OrderLineId;
  readonly search: string;
  readonly isOpen: boolean;
  readonly onClose: () => void;
  readonly onAfterClose?: (() => void) | undefined;
};

type PreviewState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly detail: OrderLineDetail; readonly timeline: LineTimeline }
  | { readonly kind: 'failed'; readonly message: string };

function usePreviewData({ lineId, isOpen, store }: Pick<FollowUpPreviewDrawerProps, 'lineId' | 'isOpen'> & { readonly store: ProcurementStore | undefined }) {
  const [state, setState] = useState<PreviewState>({ kind: 'loading' });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!isOpen) return;
    const abort = new AbortController();
    setState({ kind: 'loading' });
    void Promise.all([
      read({ name: 'line', id: lineId, ...(store === undefined ? {} : { store }), signal: abort.signal }),
      read({ name: 'lineTimeline', id: lineId, signal: abort.signal }),
    ]).then(([detail, timeline]) => {
      if (abort.signal.aborted) return;
      setState({ kind: 'ready', detail, timeline });
    }).catch((error: unknown) => {
      if (abort.signal.aborted) return;
      const failure = readFailureOf(error);
      setState({ kind: 'failed', message: failure === null ? '订单行预览没有读出来' : failureText(failure) });
    });
    return () => abort.abort();
  }, [lineId, isOpen, store, retry]);
  return { state, reload: () => setRetry((value) => value + 1) };
}

export function FollowUpPreviewDrawer(props: FollowUpPreviewDrawerProps) {
  const params = new URLSearchParams(props.search);
  const store = params.has('importBatchId') ? ProcurementStoreSchema.safeParse(params.get('store')).data : undefined;
  const { isImportMember: isVerifiedImport, isCheckingImportMembership } = useImportLineMember({ params, lineId: props.lineId, enabled: props.isOpen });
  const { state, reload } = usePreviewData({ lineId: props.lineId, isOpen: props.isOpen, store });
  const title = useRef<HTMLElement>(null);
  const focusDrawer = () => {
    const heading = title.current;
    const dialog = heading?.closest('[role="dialog"]');
    if (dialog && !dialog.contains(document.activeElement)) heading?.focus({ preventScroll: true });
  };
  return (
    <Drawer
      placement="right"
      size={`min(${drawerWide}px, 100vw)`}
      open={props.isOpen}
      destroyOnHidden
      classNames={{ body: 'follow-up-preview-body' }}
      focusable={{ trap: true, focusTriggerAfterClose: false }}
      onClose={props.onClose}
      afterOpenChange={(open) => { if (open) focusDrawer(); else props.onAfterClose?.(); }}
      title={<Typography.Title level={1} ref={title} tabIndex={-1} className="follow-up-preview-title">
        {state.kind === 'ready' ? `${state.detail.po.poRaw?.trim() || '无单号'} 预览` : '订单行预览'}
      </Typography.Title>}
      footer={<PreviewFooter {...props} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership} />}
    >
      {state.kind === 'loading' ? <Skeleton active paragraph={{ rows: 10 }} /> : null}
      {state.kind === 'failed' ? <Alert type="error" showIcon title={state.message}
        action={<Button onClick={reload}>重试</Button>} /> : null}
      {state.kind === 'ready' ? <FollowUpPreviewFields detail={state.detail} timeline={state.timeline} search={props.search} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership} /> : null}
    </Drawer>
  );
}

type PreviewMembership = Pick<Parameters<typeof LineDetailLink>[0], 'isVerifiedImport' | 'isCheckingImportMembership'>;
type PreviewDetailScope = { readonly search: string } & PreviewMembership;

function PreviewFooter({ lineId, search, isVerifiedImport, isCheckingImportMembership, onClose }: Pick<FollowUpPreviewDrawerProps, 'lineId' | 'onClose'> & PreviewDetailScope) {
  return (
    <div className="follow-up-preview-footer">
      <Button onClick={onClose}>关闭</Button>
      <LineDetailLink href={`/lines/${encodeURIComponent(lineId)}`} search={search} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership}>打开订单行详情</LineDetailLink>
    </div>
  );
}

export function FollowUpPreviewFields(props: { readonly detail: OrderLineDetail; readonly timeline: LineTimeline; readonly search?: string; readonly error?: string } & PreviewMembership) {
  const { detail, timeline, search = '', isVerifiedImport, isCheckingImportMembership } = props;
  return (
    <div className="follow-up-preview">
      {props.error === undefined || props.error === '' ? null : <Alert type="error" showIcon title={props.error} />}
      <div className="follow-up-preview-heading">
        <Typography.Title level={2}>{detail.line.nameRaw?.trim() || '品名未填写'}</Typography.Title>
        <span className="line-fact-status">{laneLabel(detail.line.lane)} · {lineStageLabel(detail.line.stage)}</span>
      </div>
      <section className="follow-up-preview-next">
        <h3>订单行下一到货</h3>
        <NextArrival detail={detail} search={search} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership} />
      </section>
      <section className="follow-up-preview-batch-list">
        <h3>各批次交期与数量</h3>
        <BatchSection detail={detail} search={search} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership} />
      </section>
      <PreviewLineFacts line={detail.line} />
      <DetailTimeline events={timeline.events} batches={detail.batches} compact />
      <section className="follow-up-preview-meta">
        <h3>跟进记录</h3>
        <FollowUpSection detail={detail} />
      </section>
    </div>
  );
}

function PreviewLineFacts({ line }: { readonly line: OrderLineDetail['line'] }) {
  return <section className="follow-up-preview-meta">
    <h3>订单行资料</h3>
    <dl className="line-facts">
      <LineFact label="商品编码">{line.itemCodeRaw || line.barcodeRaw || '—'}</LineFact>
      <LineFact label="供应商">{line.supplier.displayName ?? line.supplier.rawName ?? '—'}</LineFact>
      <LineFact label="工厂">{line.factory?.displayName ?? '未关联'}</LineFact>
      <LineFact label="订单量">{line.qtyOrdered === null ? '—' : lineQuantity(line.qtyOrdered, line.unit)}</LineFact>
      <LineFact label="负责人">{line.buyer?.name ?? '未分配'}</LineFact>
    </dl>
  </section>;
}

function NextArrival({ detail, search, isVerifiedImport, isCheckingImportMembership }: { readonly detail: OrderLineDetail } & PreviewDetailScope) {
  const due = detail.line.nextDue;
  if (due === null) return <p className="line-fact-muted">{nextArrivalMissing(detail)}</p>;
  const batch = detail.batches.find(({ id }) => id === due.batchId);
  const batchLink = batch === undefined ? null : <LineDetailLink href={batchPreviewHref(batch)} search={search} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership}>第 {batch.seq} 批</LineDetailLink>;
  return <dl className="line-facts follow-up-preview-next-facts">
    <LineFact label="开放批次最早的采购确认到货日"><LineDate date={due.dateBuyerConfirmed} missing="待确认" /></LineFact>
    <LineFact label="对应代工厂需求日"><LineDate date={due.dateFactoryRequired} /></LineFact>
    {batchLink === null ? null : <LineFact label="对应批次">{batchLink}</LineFact>}
    {due.overdueDays === null || due.overdueDays <= 0 ? null : <LineFact label="逾期天数">
      <span className="line-fact-warning">{due.overdueDays} 天</span>
    </LineFact>}
  </dl>;
}

function nextArrivalMissing(detail: OrderLineDetail): string {
  const open = detail.batches.filter((batch) => isOpenBatch(batch.status));
  if (open.length === 0) return '当前没有开放批次。历史批次的采购确认到货日见下方。';
  if (open.every((batch) => batch.dateBuyerConfirmed === null)) return '开放批次尚未填写采购确认到货日。';
  return '订单行暂无汇总日期，可在下方核对各批次的采购确认到货日。';
}

function batchPreviewHref(batch: OrderLineDetail['batches'][number]): string {
  return `/lines/${encodeURIComponent(batch.orderLineId)}?focusBatch=${encodeURIComponent(batch.id)}`;
}

function BatchSection({ detail, search, isVerifiedImport, isCheckingImportMembership }: { readonly detail: OrderLineDetail } & PreviewDetailScope) {
  if (detail.batches.length === 0) return <p className="line-fact-muted">暂无批次</p>;
  const due = detail.line.nextDue;
  return <ul className="follow-up-preview-batches" role="list">
    {detail.batches.map((batch) => {
      const isNext = due?.batchId === batch.id && due.dateBuyerConfirmed !== null;
      return <li key={batch.id} className="follow-up-preview-batch">
        <div className="follow-up-preview-heading">
          <h4>{`第 ${batch.seq} 批${isNext ? ' · 下一到货' : ''}`}</h4>
          <span className="line-fact-status">{batchStatusLabel(batch.status)}</span>
          <LineDetailLink href={batchPreviewHref(batch)} search={search} isVerifiedImport={isVerifiedImport} isCheckingImportMembership={isCheckingImportMembership}>查看第 {batch.seq} 批</LineDetailLink>
        </div>
        <BatchDeliveryDates batch={batch} shouldShowFirstConfirmation={batch.firstConfirmedDate !== null && batch.firstConfirmedDate !== batch.dateBuyerConfirmed} />
        <BatchDeliveryQuantities batch={batch} />
      </li>;
    })}
  </ul>;
}

function FollowUpSection({ detail }: { readonly detail: OrderLineDetail }) {
  if (detail.followUps.length === 0) return <p className="line-fact-muted">暂无跟进记录</p>;
  return <ul className="follow-up-preview-notes" role="list">{detail.followUps.map((item) => <li key={item.id}>
    <div><strong>{followUpKindLabel(item.kind)}</strong> · {followUpSubject(item.batchId, detail.batches)}</div>
    <p className="follow-up-preview-note">{item.text}</p>
    <p className="line-fact-muted">登记人 {item.createdBy}</p>
  </li>)}</ul>;
}
