import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { Alert, Button, Collapse, Result, Select, Skeleton, Space, Tag, Typography } from 'antd';
import { ProcurementStoreSchema, ShipmentViewSchema, type OrderLineDetail, type ProcurementStore, type TimelineEvent } from '@sw/contracts';
import { laneLabel, lineStageLabel } from '@sw/domain';
import { apiErrorMessage, apiSend } from '../../../shared/api/client.js';
import { failureText, read, readFailureOf } from '../../../shared/api/reads.js';
import { adoptShipmentPrefill, missingDeliveredText, showsRecordEdits, useFollowUpSearch } from '../../../features/follow-up/index.js';
import { useCan, useCanWrite } from '../../../shared/actor.js';
import { PageHeader } from '../../../shared/ui/page.js';
import { MissingValue, presentRaw } from '../../../shared/ui/widgets.js';
import { LineRecordDrawer } from './RecordSession.js';
import { BuyerControls } from './buyer-controls.js';
import { OrderLineNote, ProcurementSection } from './procurement.js';
import { ProcurementDateEvidence } from '../../../features/plan/index.js';
import { ScheduleReports } from './schedule-reports.js';
import { DetailTimeline } from './DetailTimeline.js';
import { BatchSection } from './batch-detail.js';
import { LineFact, lineQuantity } from './line-facts.js';
import { orderScheduleAddress, readLineDetailBack, useLineDetailNavigation } from './desk-navigation.js';
import { LineImportMembership } from './import-detail-verification.js';
import { RelatedOrderLoadError, RelatedOrderReturnRegion } from './related-order-return.js';

export function lineTitle(poRaw: string | null): string {
  return poRaw === null || poRaw === '' ? '无单号' : poRaw;
}

export function LineDetailPage() {
  const { id = '' } = useParams();
  const [params] = useFollowUpSearch();
  const store = ProcurementStoreSchema.safeParse(params.get('store')).data;
  const { back, membership } = useLineDetailNavigation();
  return <LineImportMembership.Provider value={membership}>
    <LineDetailContent key={JSON.stringify([id, store])} lineId={id} store={store} back={back} isCheckingImportSource={membership.isCheckingImportSource} />
  </LineImportMembership.Provider>;
}

function useLineDetailRead({ lineId, store }: { readonly lineId: string; readonly store: ProcurementStore | undefined }) {
  const [detail, setDetail] = useState<OrderLineDetail | null>(null);
  const [events, setEvents] = useState<readonly TimelineEvent[]>([]);
  const [readError, setReadError] = useState('');
  const latestRead = useRef<AbortController | null>(null);
  const load = useCallback(async () => {
    latestRead.current?.abort();
    const controller = new AbortController();
    latestRead.current = controller;
    try {
      const [current, timeline] = await Promise.all([
        read({ name: 'line', id: lineId, ...(store === undefined ? {} : { store }), signal: controller.signal }),
        read({ name: 'lineTimeline', id: lineId, signal: controller.signal }),
      ]);
      if (controller.signal.aborted) return;
      setDetail(current);
      setEvents(timeline.events);
      setReadError('');
    } catch (error: unknown) {
      if (controller.signal.aborted) return;
      const failure = readFailureOf(error);
      setReadError(failure === null ? '订单行没有读出来。' : failureText(failure));
    }
  }, [lineId, store]);
  useEffect(() => {
    if (lineId !== '') void load();
    return () => latestRead.current?.abort();
  }, [lineId, load]);
  return { detail, setDetail, events, readError, load };
}

function LineDetailContent({ lineId, store, back, isCheckingImportSource }: { readonly lineId: string; readonly store: ProcurementStore | undefined; readonly back: ReturnType<typeof readLineDetailBack>; readonly isCheckingImportSource: boolean }) {
  const { detail, setDetail, events, readError, load } = useLineDetailRead({ lineId, store });
  const [message, setMessage] = useState('');
  return (
    <RelatedOrderReturnRegion isBusy={isCheckingImportSource}>
      <div className="line-detail">
        <LineDetailHeader detail={detail} back={back} onBuyerSaved={(saved) => {
          if (detail === null) return;
          const { pendingBuyerName: _pendingBuyerName, ...current } = detail;
          void _pendingBuyerName;
          setDetail({ ...current, line: { ...current.line, buyer: saved.line.buyer } });
          void load();
        }} />
        {detail === null && readError !== '' ? <RelatedOrderLoadError>
          <Result
            status="error"
            title="订单行没有读出来"
            subTitle={readError}
            extra={[
              <Button key="retry" type="primary" onClick={load}>重试</Button>,
              <Button key="back" onClick={() => window.history.back()}>返回</Button>,
            ]}
          />
        </RelatedOrderLoadError> : (
          <>
            {readError === '' ? null : <Alert type="error" showIcon title={readError} action={<Button onClick={load}>重试</Button>} />}
            {message === '' ? null : <Alert type="info" showIcon title={message} />}
            {detail === null ? <Skeleton active paragraph={{ rows: 8 }} /> : <LineBody detail={detail} events={events} lineId={lineId} setMessage={setMessage} onReload={load} />}
          </>
        )}
      </div>
    </RelatedOrderReturnRegion>
  );
}

function LineDetailHeader({ detail, back, onBuyerSaved }: {
  readonly detail: OrderLineDetail | null;
  readonly back: ReturnType<typeof readLineDetailBack>;
  readonly onBuyerSaved: (saved: OrderLineDetail) => void;
}) {
  const title = detail === null ? '订单行' : lineTitle(detail.po.poRaw);
  const browserTitle = [title, detail?.line.nameRaw].filter(Boolean).join(' · ');
  return <>
    {back === null ? null : <div className="line-detail-return"><Link to={back.to} state={back.state}>{back.label}</Link></div>}
    <header className="line-detail-panel">
      <PageHeader title={title} browserTitle={browserTitle} showIdentity />
      {detail === null ? null : <>
        <LineIdentity line={detail.line} />
        <BuyerControls detail={detail} onSaved={onBuyerSaved} />
      </>}
    </header>
  </>;
}

function LineIdentity({ line }: { readonly line: OrderLineDetail['line'] }) {
  const code = line.itemCodeRaw || line.barcodeRaw;
  return <>
    <div className="line-detail-identity">
      <strong>{line.nameRaw || '品名未填写'}</strong>
      <span className="line-fact-status">{laneLabel(line.lane)} · {lineStageLabel(line.stage)}</span>
    </div>
    <dl className="line-facts">
      <LineFact label="商品编码">{code || '—'}</LineFact>
      <LineFact label="供应商">{line.supplier.displayName ?? line.supplier.rawName ?? '—'}</LineFact>
      <LineFact label="订单量">{line.qtyOrdered === null ? '—' : lineQuantity(line.qtyOrdered, line.unit)}</LineFact>
    </dl>
    <p className="line-fact-muted line-detail-id">订单行 {line.id}</p>
  </>;
}

type Reload = {
  readonly lineId: string;
  readonly setMessage: (message: string) => void;
  readonly onReload: () => Promise<void>;
};

function LineBody({ detail, events, lineId, setMessage, onReload }: { readonly detail: OrderLineDetail; readonly events: readonly TimelineEvent[] } & Reload) {
  const canRecord = useCanWrite('records.write');
  const [params] = useSearchParams();
  const isComponent = detail.line.origin === 'import_procurement_component';
  const actorNames = new Map(events.flatMap(({ actor }) => actor === null ? [] : [[actor.id, actor.name]]));
  return (
    <>
      {detail.line.missingInLatestImport ? <Alert type="warning" showIcon title="最近一次导入里没有这一行" /> : null}
      {detail.line.latestImportPresence === 'unknown' ? <Alert type="info" showIcon title="本批是部分导入，未判断未出现订单行是否缺失" /> : null}
      <div className="line-detail-columns">
        <div className="line-detail-delivery">
          <BatchSection detail={detail} actorNames={actorNames} canRecord={canRecord} lineId={lineId} setMessage={setMessage} onReload={onReload} />
        </div>
        <div className="line-detail-history line-detail-stack">
          {canRecord ? <OrderLineNote lineId={lineId} onReload={onReload} /> : null}
          <DetailTimeline events={events} batches={detail.batches} />
        </div>
        <div className="line-detail-evidence line-detail-stack">
          <ProcurementSection detail={detail} />
          {detail.procurementSchedule === undefined ? null : <ProcurementScheduleEvidence detail={detail} params={params} />}
          {isComponent ? null : <FactorySummary detail={detail} />}
          {isComponent ? null : <ScheduleReports rows={detail.factoryReports.schedule} ordered={detail.line.qtyOrdered} shipped={detail.line.factoryDeliveredQty.value} received={detail.line.receivedQty} />}
          <Shipments detail={detail} onReload={onReload} setMessage={setMessage} />
        </div>
      </div>
      {canRecord ? <LineRecordDrawer detail={detail} onReload={onReload} /> : null}
    </>
  );
}

function ProcurementScheduleEvidence({ detail, params }: { readonly detail: OrderLineDetail; readonly params: URLSearchParams }) {
  const schedule = detail.procurementSchedule;
  if (schedule === undefined) return null;
  const href = orderScheduleAddress({ params, lineId: detail.line.id });
  return <section aria-label="采购排期日期" className="line-detail-panel line-detail-stack">
    <Typography.Title level={2}>采购排期日期</Typography.Title>
    <ProcurementDateEvidence schedule={schedule} batches={detail.batches} />
    <Link to={href}>查看订单与任务排期</Link>
  </section>;
}

function FactorySummary({ detail }: { readonly detail: OrderLineDetail }) {
  const delivered = detail.line.factoryDeliveredQty;
  return (
    <section className="line-detail-panel line-detail-stack">
      <Collapse
        items={[{ key: 'snapshot', label: '来源事实', children: <ImportedSnapshot snapshot={detail.snapshot} /> }]}
      />
      {delivered.value === null ? <p><MissingValue reason={delivered.missingReason ?? 'no_matching_record'} {...presentRaw(delivered.raw)} /> {missingDeliveredText()}</p> : <p>代工厂已交 {delivered.value}</p>}
    </section>
  );
}

function ImportedSnapshot({ snapshot }: { readonly snapshot: OrderLineDetail['snapshot'] }) {
  const canReadImport = useCan('imports.read');
  if (snapshot === null) return <p>暂无导入快照</p>;
  const imported = Object.values(snapshot.fields).map(({ provenance }) => provenance)
    .filter((source) => source.kind === 'import' || source.kind === 'factory_report');
  const isFactoryReport = imported.some((source) => source.kind === 'factory_report' || source.template === 'factory-progress-v1');
  const sources = new Set(imported.map((source) => `${source.sheet} 第 ${source.rowNo} 行`));
  return <div>
    <p><Tag variant="filled">{isFactoryReport ? '工厂上报' : '原表'}</Tag>{canReadImport
      ? <Link to={`/imports/${encodeURIComponent(snapshot.importBatchId)}`}>查看导入批次</Link>
      : snapshot.importBatchId}</p>
    {sources.size === 0 ? null : <ul>{[...sources].map((source) => <li key={source}>{source}</li>)}</ul>}
  </div>;
}

function Shipments({ detail, onReload, setMessage }: { readonly detail: OrderLineDetail; readonly onReload: () => void; readonly setMessage: (message: string) => void }) {
  const canRecord = useCanWrite('records.write');
  if (!canRecord) return null;
  return (
    <div>
      {detail.factoryReports.shipments.map((row) => (
        <AdoptRow key={row.id} rowId={row.id} qty={row.payload.qty.value} shippedOn={row.payload.shipOrArriveOn.value} batches={detail.batches.filter((batch) => showsRecordEdits(batch.status))} onReload={onReload} setMessage={setMessage} />
      ))}
    </div>
  );
}

function AdoptRow(props: { readonly rowId: string; readonly qty: number | null; readonly shippedOn: string | null; readonly batches: OrderLineDetail['batches']; readonly onReload: () => void; readonly setMessage: (message: string) => void }) {
  const prefill = adoptShipmentPrefill({ qty: props.qty, shippedOn: props.shippedOn });
  const [batchId, setBatchId] = useState(props.batches[0]?.id ?? '');
  return (
    <Space wrap>
      <Typography.Text>出货 {prefill.qty ?? ''} {prefill.shippedOn ?? ''}</Typography.Text>
      <Select
        aria-label="采纳到批次"
        style={{ width: 160 }}
        value={batchId}
        options={props.batches.map((batch) => ({ value: batch.id, label: `批次 ${batch.seq}` }))}
        onChange={setBatchId}
      />
      <Button disabled={batchId === ''} onClick={() => { void adopt({ rowId: props.rowId, batchId, prefill, onReload: props.onReload, setMessage: props.setMessage }); }}>采纳待补证</Button>
    </Space>
  );
}

async function adopt(input: { readonly rowId: string; readonly batchId: string; readonly prefill: { readonly qty: number | null; readonly shippedOn: string | null }; readonly onReload: () => void; readonly setMessage: (message: string) => void }) { const { rowId, batchId, prefill, onReload, setMessage } = input;
  const isFailed = await sendOrReport(setMessage, apiSend({
    path: `/api/v1/factory-reports/shipment-rows/${encodeURIComponent(rowId)}/adopt`,
    method: 'POST',
    body: { batchId, ...(prefill.qty === null ? {} : { qty: prefill.qty }), ...(prefill.shippedOn === null ? {} : { shippedOn: prefill.shippedOn }) },
    schema: ShipmentViewSchema,
  }));
  if (!isFailed) onReload();
}

async function sendOrReport(setMessage: (message: string) => void, pending: Promise<unknown>): Promise<boolean> {
  try {
    await pending;
    return false;
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    setMessage(message);
    return true;
  }
}
