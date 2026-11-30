import { Button, Empty, Form, Input, Space, Typography } from 'antd';
import { useId, useMemo, useRef, useState, type ComponentRef } from 'react';
import { FactoryReportRowViewSchema, OrderLineDetailSchema, type FactoryReportRowView } from '@sw/contracts';
import { useCanWrite } from '../../shared/actor.js';
import { apiSend } from '../../shared/api/client.js';
import { surfaceStyle } from '../../shared/ui/page.js';
import { SectionRow } from '../../shared/ui/section.js';
import { fontSize, space } from '../../theme/tokens.js';
import { FactoryRowsPage, factoryRowsReader } from './FactoryRowsPage.js';
import { FactoryReviewDrawer, useFactoryReviewSelection, type ReviewableFactoryRow } from './FactoryReviewDrawer.js';
import { unlinkedRowText } from './unlinked-row-text.js';

const base = '/api/v1/factory-reports';
export const readUnlinked = factoryRowsReader(`${base}/unlinked`, FactoryReportRowViewSchema);

export type RowAction = { readonly kind: 'link' | 'create'; readonly rowKey: string };

type LinkTarget = {
  readonly table: NonNullable<ReturnType<typeof tableName>>;
  readonly rowId: string;
  readonly orderLineId: string;
};
type RowLink = LinkTarget & { readonly rowKey: string };

type RowActionState = {
  readonly busy: boolean;
  readonly pending: RowAction | null;
  readonly onAction: (action: RowAction, write: () => Promise<string>) => void;
};

export function UnlinkedRows({ batchId, revision, ...actions }: RowActionState & { readonly batchId: string | null; readonly revision: number }) {
  const read = useMemo(() => batchId === null ? readUnlinked : factoryRowsReader(
    `${base}/unlinked?${new URLSearchParams({ importBatchId: batchId })}`, FactoryReportRowViewSchema,
  ), [batchId]);
  const canLink = useCanWrite('master.review');
  const canReadImport = useCanWrite('imports.read');
  const canCreate = useCanWrite('records.write');
  const { term, lineId, controls, requestLink } = useQueueFilters(canLink, actions);
  const selection = useFactoryReviewSelection();
  const matches = (row: FactoryReportRowView) => row.sheetName.includes(term) || String(row.rowNo).includes(term);
  return <>
    <div role="region" aria-label="工厂待审结果" tabIndex={-1} ref={selection.queue}>
      <FactoryRowsPage key={revision} title={batchId === null ? '当前待处理上报' : '本批待处理上报'} read={read} disabled={actions.busy} controls={controls}
        renderStatus={(rows) => <Typography.Text role="status" type="secondary" style={{ fontSize: fontSize.meta }}>
          {rows === null || term === '' ? '' : `本页 ${rows.filter(matches).length} 条匹配`}
        </Typography.Text>}>
        {(rows) => {
          const visible = rows.filter(matches);
          return <>
            {visible.length === 0 ? emptyQueue(batchId, rows.length > 0) : null}
            {visible.map((row) => <UnlinkedRow key={`${row.kind}:${row.id}`} row={row} orderLineId={lineId}
              canLink={canLink} canCreate={canCreate} onLink={requestLink} onReview={canLink && canReadImport ? selection.show : undefined} {...actions} />)}
          </>;
        }}
      </FactoryRowsPage>
    </div>
    {reviewDrawer({ selection, actions })}
  </>;
}

function useQueueFilters(canLink: boolean, { busy, onAction }: RowActionState) {
  const id = useId();
  const [query, setQuery] = useState('');
  const [lineId, setLineId] = useState('');
  const reason = useLinkReason({ id: `${id}-reason`, busy, onAction });
  const controls = (
    <Space wrap align="start" size={space[1]} style={{ ...surfaceStyle(), display: 'flex', padding: space[2], marginBottom: space[3] }}>
      <Form.Item label="筛选本页表名或行号" htmlFor={`${id}-filter`} colon={false} style={{ margin: 0 }}>
        <Input id={`${id}-filter`} value={query} onChange={(event) => setQuery(event.target.value)} allowClear />
      </Form.Item>
      {canLink ? <Form.Item label="订单行编号" htmlFor={`${id}-line`} colon={false} style={{ margin: 0 }}>
        <Input id={`${id}-line`} value={lineId} onChange={(event) => setLineId(event.target.value)} disabled={busy} />
      </Form.Item> : null}
      {canLink ? reason.field : null}
    </Space>
  );
  return { term: query.trim(), lineId: lineId.trim(), controls, requestLink: reason.requestLink };
}

function reviewDrawer({ selection, actions }: { readonly selection: ReturnType<typeof useFactoryReviewSelection>; readonly actions: RowActionState }) {
  const selected = selection.selection;
  if (selected === null) return null;
  const row = selected.row;
  const table = tableName(row.kind);
  if (table === null) return null;
  return <FactoryReviewDrawer key={`${row.kind}:${row.id}`} row={row} isOpen={selection.isOpen}
    isBusy={actions.busy} dismiss={selection.dismiss} onAfterClose={selection.afterClose}
    onAction={(write) => actions.onAction({ kind: 'link', rowKey: `${row.kind}:${row.id}` }, write)}
    link={(choice) => linkReport({ table, rowId: row.id, ...choice })} />;
}

function emptyQueue(batchId: string | null, hasRows: boolean) {
  if (hasRows) return <Empty description="本页没有符合筛选条件的上报。" />;
  return <Empty description={batchId === null ? '没有待处理上报。' : '本批没有当前待处理的上报。'}>
    {batchId === null ? <Button href="/imports">去导入</Button> : null}
  </Empty>;
}

function useLinkReason({ id, busy, onAction }: { readonly id: string; readonly busy: boolean; readonly onAction: RowActionState['onAction'] }) {
  const [value, setValue] = useState('');
  const [isInvalid, setInvalid] = useState(false);
  const input = useRef<ComponentRef<typeof Input.TextArea>>(null);
  const error = `${id}-error`;
  const field = <Form.Item label="挂接原因" htmlFor={id} required colon={false} style={{ margin: 0 }}
    validateStatus={isInvalid ? 'error' : ''} help={isInvalid ? <span id={error} role="alert">请输入挂接原因。</span> : null}>
    <Input.TextArea ref={input} id={id} name="reason" value={value} required disabled={busy} autoSize={{ minRows: 2, maxRows: 4 }}
      aria-invalid={isInvalid || undefined} aria-describedby={isInvalid ? error : undefined}
      onChange={(event) => { setValue(event.target.value); setInvalid(false); }} />
  </Form.Item>;
  return {
    field,
    requestLink({ rowKey, ...target }: RowLink) {
      const reason = value.trim();
      if (reason === '') {
        setInvalid(true);
        input.current?.focus();
        return;
      }
      onAction({ kind: 'link', rowKey }, async () => {
        const message = await linkReport({ ...target, reason });
        setValue('');
        return message;
      });
    },
  };
}

function UnlinkedRow({ row, orderLineId, canLink, canCreate, busy, pending, onAction, onLink, onReview }: RowActionState & {
  readonly row: FactoryReportRowView;
  readonly orderLineId: string;
  readonly canLink: boolean;
  readonly canCreate: boolean;
  readonly onLink: (input: RowLink) => void;
  readonly onReview: ((row: ReviewableFactoryRow, trigger: HTMLElement) => void) | undefined;
}) {
  const rowKey = `${row.kind}:${row.id}`;
  const table = tableName(row.kind);
  const operation = pending?.rowKey === rowKey ? pending.kind : null;
  return <SectionRow action={<Space wrap>
    {row.kind !== 'customer_supplied' && onReview !== undefined ? <Button disabled={busy}
      onClick={(event) => onReview(row, event.currentTarget)}>查看候选</Button> : null}
    {canLink && table !== null ? <Button loading={operation === 'link'} disabled={orderLineId === '' || busy}
      onClick={() => onLink({ table, rowId: row.id, orderLineId, rowKey })}>挂接</Button> : null}
    {canCreate && row.kind === 'in_transit' ? <Button loading={operation === 'create'} disabled={busy}
      onClick={() => onAction({ kind: 'create', rowKey }, () => createLine(row.id))}>建成订单行</Button> : null}
  </Space>}>
    <Typography.Text>{unlinkedRowText(row)}</Typography.Text>
  </SectionRow>;
}

function tableName(kind: FactoryReportRowView['kind']) {
  if (kind === 'in_transit') return 'in-transit';
  if (kind === 'packaging_combo') return 'packaging-combo';
  if (kind === 'customer_supplied') return null;
  return kind;
}

async function linkReport({ table, rowId, ...body }: LinkTarget & { readonly reason: string }) {
  await apiSend({ path: `${base}/${table}/${encodeURIComponent(rowId)}/link`, method: 'POST', body: { ...body, reviewScope: 'pending' }, schema: FactoryReportRowViewSchema });
  return '已挂接订单行。';
}

async function createLine(rowId: string) {
  await apiSend({ path: `${base}/in-transit/${encodeURIComponent(rowId)}/create-line`, method: 'POST', body: {}, schema: OrderLineDetailSchema });
  return '已从在途上报建立订单行。';
}
