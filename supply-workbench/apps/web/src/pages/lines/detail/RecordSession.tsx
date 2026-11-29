import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Button, Drawer, Typography, type ButtonProps } from 'antd';
import type { BatchView, OrderLineDetail } from '@sw/contracts';
import { ApiError } from '../../../shared/api/client.js';
import {
  businessToday,
  canAddBatch,
  createDraft,
  draftTitle,
  postManualBatch,
  postReceipt,
  postShipment,
  openBatchActions,
  receiptDraft,
  RecordForm,
  shipDraft,
  showsRecordEdits,
  type RecordDraft,
} from '../../../features/follow-up/index.js';
import { loadBatchReceivers } from '../../../features/master-data/index.js';
import { drawerWidth } from '../../../theme/tokens.js';
import { writeUrlState } from '../../../shared/hooks/url-state.js';
import { useLineDetailSearchParams } from './desk-navigation.js';
import { RecordContext } from './record-context.js';
import './record-session.css';

type RecordDrawer = 'ship' | 'receipt' | 'create';

export function recordTriggerProps({ drawer, subjectId, reportId }: {
  readonly drawer: RecordDrawer;
  readonly subjectId: string;
  readonly reportId?: string;
}) {
  return {
    id: ['line-record-trigger', drawer, subjectId, reportId ?? ''].join(':'),
    'aria-haspopup': 'dialog',
  } satisfies Pick<ButtonProps, 'id' | 'aria-haspopup'>;
}

export function recordAnchorId(subjectId: string) {
  return `line-record-anchor:${subjectId}`;
}

export function LineRecordDrawer(props: {
  readonly detail: OrderLineDetail;
  readonly onReload: () => Promise<void>;
}) {
  const { params, setParams } = useLineDetailSearchParams();
  const drawer = params.get('drawer');
  const batchId = params.get('batchId') ?? '';
  const reportId = params.get('reportId') ?? '';
  if (drawer !== 'ship' && drawer !== 'receipt' && drawer !== 'create') return null;
  return (
    <RecordSession
      key={`${drawer}:${batchId}:${reportId}`}
      detail={props.detail}
      drawer={drawer}
      batchId={batchId}
      reportId={reportId}
      onReload={props.onReload}
      onClose={() => setParams(new URLSearchParams(writeUrlState(params.toString(), { drawer: null, batchId: null, reportId: null })))}
    />
  );
}

export function openRecord(input: {
  readonly search: string;
  readonly setParams: (next: URLSearchParams) => void;
  readonly drawer: RecordDrawer;
  readonly batchId: string;
  readonly reportId?: string;
}) {
  const batchId = input.drawer === 'create' ? null : input.batchId;
  input.setParams(new URLSearchParams(writeUrlState(input.search, { drawer: input.drawer, batchId, reportId: input.reportId ?? null })));
}

type SaveError = { readonly message: string; readonly canRetry: boolean };

function RecordSession(props: {
  readonly detail: OrderLineDetail;
  readonly drawer: RecordDrawer;
  readonly batchId: string;
  readonly reportId: string;
  readonly onReload: () => Promise<void>;
  readonly onClose: () => void;
}) {
  const batch = props.detail.batches.find((row) => row.id === props.batchId);
  const [warehouses, setWarehouses] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  const [draft, setDraft] = useState<RecordDraft | null>(() => draftFromQuery({ ...props, batch }));
  const [isFirstBatch] = useState(() => props.drawer === 'create' && props.detail.batches.length === 0);
  const { serverError, setServerError, isPending, onSubmit, onClose } = useRecordSave(props);
  const formId = useId();
  const contextId = `${formId}-context`;
  const receiverId = props.detail.line.receiver?.id;
  const subjectId = props.drawer === 'create' ? props.detail.line.id : props.batchId;
  const triggerId = recordTriggerProps({ drawer: props.drawer, subjectId, reportId: props.reportId }).id;
  useRecordReturnFocus(draft === null ? null : triggerId, recordAnchorId(subjectId));
  useEffect(() => { if (props.drawer === 'create') void readWarehouses(setWarehouses, setServerError); }, [props.drawer]);
  useEffect(() => {
    if (receiverId == null || !warehouses.some((row) => row.id === receiverId)) return;
    setDraft((current) => current?.kind === 'create' && current.receiverPartyId === '' ? { ...current, receiverPartyId: receiverId } : current);
  }, [receiverId, warehouses]);
  if (draft === null) return null;
  return (
    <RecordDrawerPanel title={recordTitle(draft)} formId={formId} contextId={contextId} isPending={isPending}
      isSubmitDisabled={isPending || serverError?.canRetry === false} onClose={onClose}>
      <RecordContext id={contextId} detail={props.detail} drawer={props.drawer} batch={batch} />
      <RecordForm id={formId} draft={draft} error={serverError?.message ?? ''} warehouses={warehouses}
        onSubmit={() => onSubmit(draft, isFirstBatch)} onChange={(next) => { setServerError(null); setDraft(next); }} />
    </RecordDrawerPanel>
  );
}

function RecordDrawerPanel({ title, formId, contextId, isPending, isSubmitDisabled, onClose, children }: {
  readonly title: string;
  readonly formId: string;
  readonly contextId: string;
  readonly isPending: boolean;
  readonly isSubmitDisabled: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const titleRef = useRef<HTMLElement>(null);
  return (
    <Drawer placement="right" size={`min(${drawerWidth}px, 100%)`} open onClose={onClose}
      rootClassName="line-record-drawer" classNames={{ body: 'line-record-drawer-body', close: 'line-record-drawer-close' }}
      closable={{ 'aria-label': `关闭${title}` }} focusable={{ trap: true, focusTriggerAfterClose: false }}
      title={<Typography.Title level={2} className="line-record-drawer-title" ref={titleRef} tabIndex={-1}>{title}</Typography.Title>}
      aria-describedby={contextId} afterOpenChange={(open) => {
        const heading = titleRef.current;
        if (open && heading !== null && heading.closest('[role="dialog"]') === document.activeElement) heading.focus({ preventScroll: true });
      }} footer={
      <div className="record-form-footer line-record-actions">
        <Button htmlType="button" onClick={onClose}>取消</Button>
        <Button type="primary" htmlType="submit" aria-label={title} aria-busy={isPending} form={formId} loading={isPending} disabled={isSubmitDisabled}>{title}</Button>
      </div>
    }>
      {children}
    </Drawer>
  );
}

function recordTitle(draft: RecordDraft): string {
  if (draft.kind === 'ship' && draft.fulfillment?.kind === 'verified' && draft.fulfillment.reportId !== undefined) return '核实实发';
  return draftTitle(draft);
}

function useRecordReturnFocus(triggerId: string | null, anchorId: string) {
  useEffect(() => {
    if (triggerId === null) return;
    return () => {
      window.requestAnimationFrame(() => {
        if (document.querySelector('.line-record-drawer') !== null || document.activeElement !== document.body) return;
        (document.getElementById(triggerId) ?? document.getElementById(anchorId))?.focus();
      });
    };
  }, [anchorId, triggerId]);
}

function useRecordSave(props: { readonly onClose: () => void; readonly onReload: () => Promise<void> }) {
  const [serverError, setServerError] = useState<SaveError | null>(null);
  const [isPending, setPending] = useState(false);
  const isSaving = useRef(false);
  const isCurrent = useRef(true);
  useEffect(() => {
    isCurrent.current = true;
    return () => { isCurrent.current = false; };
  }, []);
  const onClose = () => {
    isCurrent.current = false;
    props.onClose();
  };
  const onSubmit = (draft: RecordDraft, firstBatchOnly: boolean) => {
    if (isSaving.current || serverError?.canRetry === false) return;
    isSaving.current = true;
    setServerError(null);
    setPending(true);
    void submit({ draft, firstBatchOnly, setServerError, onClose: () => {
      if (isCurrent.current) onClose();
    }, onReload: props.onReload }).finally(() => {
      isSaving.current = false;
      if (isCurrent.current) setPending(false);
    });
  };
  return { serverError, setServerError, isPending, onClose, onSubmit };
}

function draftFromQuery(input: {
  readonly detail: OrderLineDetail;
  readonly drawer: RecordDrawer;
  readonly batch: BatchView | undefined;
  readonly reportId: string;
}): RecordDraft | null {
  if (input.drawer === 'create') return newBatchDraft(input.detail);
  const batch = input.batch;
  if (batch === undefined) return null;
  if (!canOpenRecord({ status: batch.status, drawer: input.drawer, reportId: input.reportId })) return null;
  if (input.drawer === 'ship') return shipmentDraft(batch, input.reportId);
  const draft = receiptDraft({ batchId: batch.id, plannedQty: batch.plannedQty, receivedQty: batch.receivedQty, lane: input.detail.line.lane, today: businessToday() });
  return {
    ...draft,
    qty: 0,
    fulfillment: { kind: 'received', unit: batch.fulfillment?.unit ?? null, evidence: '', disposition: 'normal' },
  };
}

function newBatchDraft(detail: OrderLineDetail): RecordDraft | null {
  if (!canAddBatch(detail.line)) return null;
  return createDraft({
    lineId: detail.line.id,
    qtyOrdered: detail.batches.length === 0 ? detail.line.qtyOrdered : null,
    receiverPartyId: detail.line.receiver?.id ?? null,
    warehouses: [],
  });
}

function canOpenRecord(input: {
  readonly status: OrderLineDetail['batches'][number]['status'];
  readonly drawer: 'ship' | 'receipt';
  readonly reportId: string;
}): boolean {
  if (input.drawer === 'ship' && input.reportId !== '') return showsRecordEdits(input.status);
  return openBatchActions(input.status).some((action) => action.kind === input.drawer);
}

function shipmentDraft(batch: OrderLineDetail['batches'][number], reportId: string): RecordDraft {
  const draft = shipDraft({ batchId: batch.id, plannedQty: batch.plannedQty, shippedQty: batch.shippedQty, today: businessToday() });
  const report = batch.shipments.find((row) => row.id === reportId && row.voidedAt === null && row.fulfillment?.kind === 'reported');
  if (report === undefined) return {
    ...draft,
    qty: 0,
    fulfillment: { kind: 'verified', unit: batch.fulfillment?.unit ?? null, evidence: '' },
  };
  return {
    ...draft,
    qty: report.qty,
    fulfillment: { kind: 'verified', unit: report.fulfillment?.unit ?? null, evidence: '', reportId: report.id },
  };
}

async function readWarehouses(
  setWarehouses: (rows: readonly { readonly id: string; readonly name: string }[]) => void,
  setServerError: (error: SaveError) => void,
) {
  try {
    setWarehouses(await loadBatchReceivers());
  } catch {
    setWarehouses([]);
    setServerError({ message: '收货方没有读出来。请关闭表单并重新打开。', canRetry: false });
  }
}

async function submit(input: {
  readonly draft: RecordDraft;
  readonly firstBatchOnly: boolean;
  readonly setServerError: (error: SaveError) => void;
  readonly onClose: () => void;
  readonly onReload: () => Promise<void>;
}) {
  try {
    await postDraft(input.draft, input.firstBatchOnly);
    await input.onReload();
    input.onClose();
  } catch (error) {
    if (isFirstBatchConflict(error)) {
      input.setServerError({ message: '首批次已存在。请关闭表单并核对现有批次。', canRetry: false });
      await input.onReload();
      return;
    }
    input.setServerError(saveErrorOf(error));
  }
}

function saveErrorOf(error: unknown): SaveError {
  if (error instanceof ApiError && error.code !== 'INTERNAL') {
    return { message: `${error.message}。请核对并修改后重新提交。`, canRetry: false };
  }
  const message = error instanceof ApiError
    ? `${error.message}。已保留填写内容，可以重新提交。`
    : '暂未收到保存结果。请先核对现有记录，再重新提交。';
  return { message, canRetry: true };
}

function isFirstBatchConflict(error: unknown): boolean {
  if (!(error instanceof ApiError) || error.code !== 'STATE_CONFLICT') return false;
  const details = error.details;
  return typeof details === 'object' && details !== null && 'state' in details && details.state === 'first_batch.exists';
}

async function postDraft(draft: RecordDraft, firstBatchOnly: boolean): Promise<void> {
  if (draft.kind === 'ship') {
    if (draft.fulfillment === undefined) return;
    await postShipment(draft);
    return;
  }
  if (draft.kind === 'receipt') {
    if (draft.fulfillment === undefined) return;
    await postReceipt(draft);
    return;
  }
  if (draft.plannedQty === null) return;
  await postManualBatch({ lineId: draft.lineId, plannedQty: draft.plannedQty, receiverPartyId: draft.receiverPartyId, firstBatchOnly });
}
