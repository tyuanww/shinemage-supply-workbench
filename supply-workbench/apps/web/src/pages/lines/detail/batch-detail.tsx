import { useState } from 'react';
import { Button, Flex, Input, Space, Typography } from 'antd';
import { BatchViewSchema, type BatchView, type OrderLineDetail } from '@sw/contracts';
import { batchStatusLabel, countsInRecordedQuantity } from '@sw/domain';
import { canAddBatch, dateChangeNeedsReason, openBatchActions, showsRecordEdits } from '../../../features/follow-up/index.js';
import { SupplierPromiseHistory } from '../../../features/plan/index.js';
import { apiErrorMessage, apiSend } from '../../../shared/api/client.js';
import { space } from '../../../theme/tokens.js';
import { openRecord, recordAnchorId, recordTriggerProps } from './RecordSession.js';
import { BatchSources } from './batch-sources.js';
import { useLineDetailSearchParams } from './desk-navigation.js';
import { FulfillmentRecords, FulfillmentReview } from './fulfillment.js';
import { BatchDeliveryDates, BatchDeliveryQuantities, LineDate } from './line-facts.js';
import { BatchUnitCorrection, ProcurementFollowUp } from './procurement.js';
import { useOrderEntryFocus } from './related-order-return.js';

type Reload = {
  readonly lineId: string;
  readonly setMessage: (message: string) => void;
  readonly onReload: () => void;
};

export function BatchSection({ detail, canRecord, actorNames, ...reload }: Reload & {
  readonly detail: OrderLineDetail;
  readonly canRecord: boolean;
  readonly actorNames: ReadonlyMap<string, string>;
}) {
  const { params, setParams } = useLineDetailSearchParams();
  const search = params.toString();
  const focusedBatch = params.get('focus') === 'buyer' ? null : params.get('focusBatch');
  const promises = new Map(Object.entries(detail.latestBatchPromises));
  return (
    <section aria-label="批次" id={recordAnchorId(detail.line.id)} tabIndex={-1} className="line-detail-panel">
      <div className="line-detail-section-heading">
        <Typography.Title level={2}>批次</Typography.Title>
        {canRecord && canAddBatch(detail.line) ? <Button {...recordTriggerProps({ drawer: 'create', subjectId: detail.line.id })} onClick={() => openRecord({ search, setParams, drawer: 'create', batchId: '' })}>新增批次</Button> : null}
      </div>
      {detail.batches.length === 0 ? <p className="line-fact-muted">暂无批次</p> : (
        <ul role="list" className="line-detail-batches">
          {detail.batches.map((batch) => (
            <BatchDetail {...reload} key={batch.id} batch={batch} detail={detail} actorNames={actorNames} focused={focusedBatch === batch.id} canRecord={canRecord}
              promise={promises.get(batch.id)}
              onOpen={(drawer, reportId) => openRecord({
                search, setParams, drawer, batchId: batch.id, ...(reportId === undefined ? {} : { reportId }),
              })} />
          ))}
        </ul>
      )}
    </section>
  );
}

function BatchDetail({ batch, detail, actorNames, focused, canRecord, promise, onOpen, lineId, setMessage, onReload }: Reload & {
  readonly batch: BatchView;
  readonly detail: OrderLineDetail;
  readonly focused: boolean;
  readonly canRecord: boolean;
  readonly promise: string | undefined;
  readonly actorNames: ReadonlyMap<string, string>;
  readonly onOpen: (drawer: 'ship' | 'receipt', reportId?: string) => void;
}) {
  const canEdit = canRecord && showsRecordEdits(batch.status);
  const confirmedKey = [batch.id, batch.dateBuyerConfirmed, batch.firstConfirmedDate].join(':');
  const row = useOrderEntryFocus<HTMLLIElement>(focused, 'center');
  return (
    <li id={recordAnchorId(batch.id)} ref={row} tabIndex={-1} className="line-detail-batch">
      <div className="line-detail-section-heading">
        <h3>第 {batch.seq} 批</h3>
        <span className="line-fact-status">{batchStatusLabel(batch.status)}</span>
      </div>
      <BatchDeliveryDates batch={batch} shouldShowFirstConfirmation />
      <BatchDeliveryQuantities batch={batch} />
      {batch.fulfillment === undefined ? null : <FulfillmentReview facts={batch.fulfillment} />}
      {canRecord ? <BatchActions batch={batch} onOpen={onOpen} /> : null}
      {canEdit && batch.fulfillment?.unit === null ? <BatchUnitCorrection batchId={batch.id} onReload={onReload} /> : null}
      {canEdit ? <BatchDate key={confirmedKey} batch={batch} onReload={onReload} setMessage={setMessage} /> : null}
      {promise === undefined ? null : <p className="line-detail-promise">
        <strong>最新工厂承诺</strong> · {promise}
      </p>}
      {canEdit ? <ProcurementFollowUp lineId={lineId} batch={batch} onReload={onReload} /> : null}
      <BatchReceiptDates batch={batch} />
      <SupplierPromiseHistory batch={batch} />
      <FulfillmentRecords batch={batch} actorNames={actorNames} canEdit={canEdit} canViewArrival={canRecord} onReload={onReload} onVerify={(reportId) => onOpen('ship', reportId)} />
      <BatchSources detail={detail} batch={batch} />
    </li>
  );
}

function BatchReceiptDates({ batch }: { readonly batch: BatchView }) {
  const dates = [...new Set(batch.receipts.filter((receipt) =>
    receipt.fulfillment?.kind === 'received' && countsInRecordedQuantity(receipt)).map(({ receivedOn }) => receivedOn))].sort();
  return dates.length === 0 ? null : <p className="line-fact-muted">
    实际收货日 {dates.map((date, index) => <span key={date}>{index === 0 ? '' : '、'}<LineDate date={date} /></span>)}
  </p>;
}

function BatchActions({ batch, onOpen }: {
  readonly batch: BatchView;
  readonly onOpen: (drawer: 'ship' | 'receipt') => void;
}) {
  const actions = openBatchActions(batch.status);
  if (actions.length === 0) return null;
  return <Flex gap={space[1]} wrap>
    {actions.map(({ kind, label }) => <Button key={kind} {...recordTriggerProps({ drawer: kind, subjectId: batch.id })} onClick={() => onOpen(kind)}>{label}</Button>)}
  </Flex>;
}

function BatchDate(props: { readonly batch: BatchView; readonly onReload: () => void; readonly setMessage: (message: string) => void }) {
  const [date, setDate] = useState(props.batch.dateBuyerConfirmed ?? '');
  const [reason, setReason] = useState('');
  const hasConfirmedDate = props.batch.firstConfirmedDate !== null;
  const isReasonRequired = dateChangeNeedsReason({ hadDate: hasConfirmedDate, reason });
  return (
    <Space wrap>
      <Input aria-label="确认日" value={date} onChange={(event) => setDate(event.target.value)} placeholder="YYYY-MM-DD" style={{ width: 160 }} />
      {hasConfirmedDate ? <Input aria-label="确认日原因" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="原因" style={{ width: 160 }} /> : null}
      <Button disabled={isReasonRequired || date === ''} onClick={() => { void saveDate({ batchId: props.batch.id, date, reason: hasConfirmedDate ? reason : undefined, onReload: props.onReload, setMessage: props.setMessage }); }}>保存确认日</Button>
    </Space>
  );
}

async function saveDate({ batchId, date, reason, onReload, setMessage }: {
  readonly batchId: string;
  readonly date: string;
  readonly reason: string | undefined;
  readonly onReload: () => void;
  readonly setMessage: (message: string) => void;
}) {
  try {
    await apiSend({
      path: `/api/v1/batches/${encodeURIComponent(batchId)}`,
      method: 'PATCH',
      body: { dateBuyerConfirmed: date, ...(reason === undefined ? {} : { reason }) },
      schema: BatchViewSchema,
    });
    setMessage('确认日已保存');
    onReload();
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    setMessage(message);
  }
}
