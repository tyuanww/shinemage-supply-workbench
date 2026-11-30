import { Alert, Button, Drawer, Flex, Form, Input, Pagination, Radio, Skeleton, Typography } from 'antd';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { FactoryReviewCandidatesSchema, type FactoryReportRowView, type FactoryReviewCandidates } from '@sw/contracts';
import { ApiError, apiErrorMessage, apiGetWithSignal } from '../../shared/api/client.js';
import { drawerWide, space } from '../../theme/tokens.js';
import { reviewConflictMessage } from './notice.js';

export type ReviewableFactoryRow = Exclude<FactoryReportRowView, { readonly kind: 'customer_supplied' }>;
type Selection = { readonly row: ReviewableFactoryRow; readonly trigger: HTMLElement };
type Choice = { readonly orderLineId: string; readonly reason: string };
type Load = { readonly kind: 'loading' } | { readonly kind: 'ready'; readonly value: FactoryReviewCandidates }
  | { readonly kind: 'error'; readonly message: string; readonly isUnavailable: boolean };

export function useFactoryReviewSelection() {
  const [selection, setSelection] = useState<Selection | null>(null);
  const [isOpen, setOpen] = useState(false);
  const queue = useRef<HTMLDivElement>(null);
  const didSubmit = useRef(false);
  return {
    selection, isOpen, queue,
    show(row: ReviewableFactoryRow, trigger: HTMLElement) {
      didSubmit.current = false;
      setSelection({ row, trigger });
      setOpen(true);
    },
    dismiss(isCompleted: boolean) {
      didSubmit.current = isCompleted;
      setOpen(false);
    },
    afterClose() {
      const trigger = selection?.trigger;
      const target = !didSubmit.current && trigger?.isConnected ? trigger : queue.current;
      target?.focus({ preventScroll: true });
      setSelection(null);
    },
  };
}

type DrawerProps = {
  readonly row: ReviewableFactoryRow;
  readonly isOpen: boolean;
  readonly isBusy: boolean;
  readonly dismiss: (isCompleted: boolean) => void;
  readonly onAfterClose: () => void;
  readonly onAction: (write: () => Promise<string>) => void;
  readonly link: (choice: Choice) => Promise<string>;
};

export function FactoryReviewDrawer(props: DrawerProps) {
  const { row, isOpen, isBusy, dismiss, onAfterClose } = props;
  const candidates = useCandidates({ row, isOpen });
  const choice = useChoice(props);
  const title = useRef<HTMLElement>(null);
  return <Drawer title={<Typography.Title level={1} ref={title} tabIndex={-1} style={{ margin: 0 }}>核对候选订单</Typography.Title>}
    open={isOpen} size={`min(${drawerWide}px, 100vw)`} onClose={() => dismiss(false)} closable={!isBusy} keyboard={!isBusy}
    mask={{ closable: false }} focusable={{ trap: true, focusTriggerAfterClose: false }}
    afterOpenChange={(open) => { if (open) title.current?.focus({ preventScroll: true }); else onAfterClose(); }}
    footer={<Flex justify="flex-end" gap={space[2]}>
      <Button disabled={isBusy} onClick={() => dismiss(false)}>取消</Button>
      <Button type="primary" loading={isBusy} disabled={!choice.canSubmit || candidates.state.kind !== 'ready'} onClick={choice.submit}>确认挂接</Button>
    </Flex>}>
    <Flex vertical gap={space[4]}>
      <SourceFields row={row} />
      <CandidateOptions state={candidates.state} isBusy={isBusy || choice.isStale} selected={choice.target} onSelect={choice.setTarget}
        onPage={(page) => { choice.clearTarget(); candidates.setPage(page); }} onRetry={candidates.retry} />
      {choice.error === null ? null : <Alert type="error" showIcon title={choice.error} />}
      {choice.target === '' ? null : choice.reasonField}
    </Flex>
  </Drawer>;
}

function useChoice({ onAction, link, dismiss, isBusy }: DrawerProps) {
  const [draft, setDraft] = useState<Choice | null>(null);
  const target = draft?.orderLineId ?? '';
  const reason = draft?.reason ?? '';
  const [error, setError] = useState<string | null>(null);
  const [isStale, setStale] = useState(false);
  const id = useId();
  const canSubmit = !isStale && target !== '' && reason.trim() !== '';
  const submit = () => {
    if (!canSubmit) return;
    setError(null);
    onAction(async () => {
      try {
        const message = await link({ orderLineId: target, reason: reason.trim() });
        dismiss(true);
        return message;
      } catch (failure: unknown) {
        const conflict = reviewConflictMessage(failure);
        setStale(conflict !== undefined);
        setError(conflict ?? apiErrorMessage(failure) ?? '挂接没有完成，请重试。');
        throw failure;
      }
    });
  };
  return {
    target, canSubmit, submit, error, isStale,
    setTarget: (orderLineId: string) => setDraft((current) => current?.orderLineId === orderLineId ? current : { orderLineId, reason: '' }),
    clearTarget: () => setDraft(null),
    reasonField: <Form.Item label="挂接原因" htmlFor={id} required colon={false} style={{ margin: 0 }}>
      <Input.TextArea id={id} value={reason} disabled={isBusy || isStale} required onChange={(event) => {
        const value = event.target.value;
        setDraft((current) => current === null ? null : { ...current, reason: value });
      }}
        autoSize={{ minRows: 2, maxRows: 4 }} />
    </Form.Item>,
  };
}

function useCandidates({ row, isOpen }: Pick<DrawerProps, 'row' | 'isOpen'>) {
  const [state, setState] = useState<Load>({ kind: 'loading' });
  const [page, setPage] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const { id, kind, importBatchId } = row;
  useEffect(() => {
    if (!isOpen) return;
    const abort = new AbortController();
    const query = new URLSearchParams({ importBatchId, page: String(page) });
    setState({ kind: 'loading' });
    const path = `/api/v1/master/factory-review/${kind}/${encodeURIComponent(id)}/candidates?${query}`;
    void apiGetWithSignal({ path, schema: FactoryReviewCandidatesSchema, signal: abort.signal }).then((value) => {
      if (!abort.signal.aborted) setState({ kind: 'ready', value });
    }).catch((error: unknown) => {
      if (abort.signal.aborted) return;
      const isUnavailable = error instanceof ApiError && error.code === 'NOT_FOUND';
      setState({ kind: 'error', isUnavailable, message: isUnavailable ? '这条厂报已不在本批待审。' : apiErrorMessage(error) ?? '候选没有读出来。' });
    });
    return () => abort.abort();
  }, [id, kind, importBatchId, isOpen, page, attempt]);
  return { state, setPage, retry: () => setAttempt((value) => value + 1) };
}

function SourceFields({ row }: { readonly row: ReviewableFactoryRow }) {
  const { payload } = row;
  const po = 'po' in payload ? payload.po.raw ?? payload.po.value?.poRaw ?? null : payload.blockMaterialPoRaw;
  const barcode = 'barcodeRaw' in payload ? payload.barcodeRaw.raw ?? payload.barcodeRaw.value : null;
  return <Flex vertical gap={space[1]}>
    <Typography.Text strong>厂报原行</Typography.Text>
    <Link to={`/imports/${encodeURIComponent(row.importBatchId)}`}>{row.sheetName} · 第 {row.rowNo} 行</Link>
    <Typography.Text style={{ overflowWrap: 'anywhere' }}>{payload.nameRaw.raw ?? payload.nameRaw.value ?? '—'}</Typography.Text>
    <Identifiers po={po} itemCode={payload.itemCodeRaw.raw ?? payload.itemCodeRaw.value} barcode={barcode} />
  </Flex>;
}

function CandidateOptions({ state, isBusy, selected, onSelect, onPage, onRetry }: {
  readonly state: Load; readonly isBusy: boolean; readonly selected: string;
  readonly onSelect: (value: string) => void; readonly onPage: (page: number) => void; readonly onRetry: () => void;
}) {
  if (state.kind === 'loading') return <Skeleton active paragraph={{ rows: 3 }} />;
  if (state.kind === 'error') return <Alert type="error" showIcon title={state.message}
    action={state.isUnavailable ? undefined : <Button onClick={onRetry}>重试</Button>} />;
  const { items, page, basis } = state.value;
  if (basis === null || items.length === 0) return <Typography.Text type="secondary">没有匹配的订单行。已知订单行编号时，可返回手工挂接。</Typography.Text>;
  const labels = { po: '采购单号', item_code: '品号', barcode: '条码' };
  return <Flex vertical gap={space[2]}>
    <Typography.Text strong>按{labels[basis]}匹配，共 {page.total} 条</Typography.Text>
    <Radio.Group aria-label="候选订单行" value={selected} disabled={isBusy} onChange={(event) => {
      if (typeof event.target.value === 'string') onSelect(event.target.value);
    }}>
      <Flex vertical gap={space[2]}>
        {items.map((candidate) => <Radio key={candidate.orderLineId} value={candidate.orderLineId}>
          <Flex vertical gap={space[1]} style={{ overflowWrap: 'anywhere' }}>
            <Typography.Text>{candidate.nameRaw ?? '未填写品名'}</Typography.Text>
            <Identifiers po={candidate.poRaw} itemCode={candidate.itemCodeRaw} barcode={candidate.barcodeRaw} />
            <Typography.Text type="secondary">订单行 {candidate.orderLineId}</Typography.Text>
          </Flex>
        </Radio>)}
      </Flex>
    </Radio.Group>
    {page.total <= page.pageSize ? null : <Pagination size="small" current={page.page} total={page.total} pageSize={page.pageSize}
      disabled={isBusy} showSizeChanger={false} onChange={onPage} />}
  </Flex>;
}

function Identifiers({ po, itemCode, barcode }: { readonly po: string | null; readonly itemCode: string | null; readonly barcode: string | null }) {
  return <Typography.Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
    采购单 {po ?? '—'} · 品号 {itemCode ?? '—'} · 条码 {barcode ?? '—'}
  </Typography.Text>;
}
