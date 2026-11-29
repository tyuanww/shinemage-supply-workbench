import { useContext, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Button, Collapse, Input, Space, Typography } from 'antd';
import { ReceiptViewSchema, ShipmentViewSchema, type BatchView, type ReceiptView, type ShipmentView } from '@sw/contracts';
import { countsInRecordedQuantity, isNotProvided, normalizeUnit, receiptSourceLabel, shipmentSourceLabel, type FulfillmentEvidence, type FulfillmentReviewReason } from '@sw/domain';
import { useFollowUpSearch } from '../../../features/follow-up/index.js';
import { apiErrorMessage, apiSend } from '../../../shared/api/client.js';
import { arrivalEvidenceLink } from './desk-navigation.js';
import { LineImportMembership } from './import-detail-verification.js';
import { recordTriggerProps } from './RecordSession.js';
import { LineDate, LineFact, LineTimestamp, lineQuantity } from './line-facts.js';

const reviewLabels = {
  unit_missing: '缺数量单位',
  unit_conflict: '单位与计划不同',
  receipt_disposition: '处置待核',
} satisfies Record<FulfillmentReviewReason, string>;

export function FulfillmentReview({ facts }: { readonly facts: NonNullable<BatchView['fulfillment']> }) {
  const warnings = [
    facts.reviewCount > 0 ? `${facts.reviewCount} 条记录待核` : '',
    facts.overShippedQty > 0 ? `超发 ${lineQuantity(facts.overShippedQty, facts.unit)}` : '',
    facts.overReceivedQty > 0 ? `超收 ${lineQuantity(facts.overReceivedQty, facts.unit)}` : '',
    facts.receiptWithoutShipmentQty > 0 ? `实收缺交运依据 ${lineQuantity(facts.receiptWithoutShipmentQty, facts.unit)}` : '',
  ].filter(Boolean);
  return warnings.length === 0 ? null : <p className="line-fact-warning">{warnings.join(' · ')}</p>;
}

export function FulfillmentRecords({ batch, actorNames, canEdit, canViewArrival, onVerify, onReload }: {
  readonly batch: BatchView;
  readonly actorNames: ReadonlyMap<string, string>;
  readonly canEdit: boolean;
  readonly canViewArrival: boolean;
  readonly onVerify: (id: string) => void;
  readonly onReload: () => void;
}) {
  const count = batch.shipments.length + batch.receipts.length;
  if (count === 0) return <p className="line-fact-muted">本批暂无发收记录</p>;
  const linked = new Map(batch.shipments.flatMap((row) =>
    row.voidedAt === null && row.fulfillment?.kind === 'verified' && row.fulfillment.reportId !== undefined
      ? [[row.fulfillment.reportId, countsInRecordedQuantity(row)] as const] : []));
  return <Collapse size="small" defaultActiveKey={['records']} items={[{
    key: 'records',
    label: `本批发收记录（${count}）`,
    children: <ol className="line-detail-records" role="list">
      {batch.shipments.map((row) => <li key={`shipment:${row.id}`}>
        <RecordFacts row={row} title={shipmentLabel(row, linked)} actorNames={actorNames} />
        <div className="line-detail-record-actions">
          {canEdit && row.voidedAt === null && row.fulfillment?.kind === 'reported' && !linked.has(row.id) ? <Button type="link"
            {...recordTriggerProps({ drawer: 'ship', subjectId: batch.id, reportId: row.id })}
            onClick={() => onVerify(row.id)}>核实报发</Button> : null}
          <VoidForm row={row} resource="shipments" canEdit={canEdit} onReload={onReload} />
        </div>
      </li>)}
      {batch.receipts.map((row) => <li key={`receipt:${row.id}`}>
        <RecordFacts row={row} title={receiptLabel(row)} actorNames={actorNames} />
        <div className="line-detail-record-actions">
          {row.fulfillment?.arrival === undefined ? <VoidForm row={row} resource="receipts" canEdit={canEdit} onReload={onReload} />
            : canViewArrival ? <ArrivalEvidenceLink arrivalId={row.fulfillment.arrival.arrivalId} /> : null}
        </div>
      </li>)}
    </ol>,
  }]} />;
}

function ArrivalEvidenceLink({ arrivalId }: { readonly arrivalId: string }) {
  const [params] = useFollowUpSearch();
  const { state } = useLocation();
  const { isImportMember, isCheckingImportMembership } = useContext(LineImportMembership);
  if (isCheckingImportMembership) return null;
  return <Link {...arrivalEvidenceLink({ arrivalId, params, state, isImportMember })}>查看到仓凭据</Link>;
}

function shipmentLabel(row: ShipmentView, linked: ReadonlyMap<string, boolean>): string {
  if (row.fulfillment == null) return '历史发货登记';
  if (row.fulfillment.kind === 'verified') return '实发登记';
  return linked.get(row.id) === true ? '工厂报发已核实' : '工厂报发待核';
}

function receiptLabel(row: ReceiptView): string {
  if (row.fulfillment == null) return '历史收货登记';
  if (row.fulfillment.disposition === 'return') return '退回记录';
  return row.fulfillment.disposition === 'rework' ? '返工记录' : '实收登记';
}

function RecordFacts({ row, title, actorNames }: {
  readonly row: ShipmentView | ReceiptView;
  readonly title: string;
  readonly actorNames: ReadonlyMap<string, string>;
}) {
  const facts = row.fulfillment;
  const warning = recordWarning(facts);
  const unit = normalizeUnit(facts?.unit);
  const context = recordContext(row);
  return <>
    <header className="line-detail-section-heading">
      <strong>{title}</strong>
      {row.voidedAt === null ? null : <span className="line-fact-warning">已作废{row.voidReason ? `（${row.voidReason}）` : ''}</span>}
    </header>
    <dl className="line-facts line-detail-record-facts">
      <LineFact label={context.dateLabel}><LineDate date={context.date} /></LineFact>
      <LineFact label="数量">{lineQuantity(row.qty, unit)}{unit === null ? '（单位未填）' : ''}</LineFact>
      <LineFact label="来源">{context.source}</LineFact>
      <LineFact label="登记人">{actorNames.get(row.createdBy) ?? row.createdBy}</LineFact>
      {row.recordedAt === undefined ? null : <LineFact label="登记时间"><LineTimestamp at={row.recordedAt} /></LineFact>}
      <LineFact label="凭据">{facts == null ? '历史记录待补证' : facts.evidence || '待补证'}</LineFact>
    </dl>
    {warning === '' ? null : <p className="line-fact-warning">{warning}</p>}
  </>;
}

function recordContext(row: ShipmentView | ReceiptView) {
  return 'shippedOn' in row
    ? { dateLabel: row.fulfillment?.kind === 'reported' ? '工厂报发日' : '发货日', date: row.shippedOn, source: shipmentSourceLabel(row.source) }
    : { dateLabel: '收货日', date: row.receivedOn, source: receiptSourceLabel(row.source) };
}

function recordWarning(facts: FulfillmentEvidence | null | undefined): string {
  if (facts == null) return '';
  if (normalizeUnit(facts.unit) === null) return '缺数量单位';
  if (isNotProvided(facts.evidence)) return '缺可回查依据';
  if (facts.kind === 'reported') return '';
  return facts.reviewReason === null ? '' : reviewLabels[facts.reviewReason];
}

function VoidForm({ row, resource, canEdit, onReload }: { readonly row: ShipmentView | ReceiptView; readonly resource: 'shipments' | 'receipts'; readonly canEdit: boolean; readonly onReload: () => void }) {
  const [isOpen, open] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [isPending, setPending] = useState(false);
  if (!canEdit || row.voidedAt !== null) return null;
  const label = resource === 'shipments' ? '作废发货' : '作废收货';
  if (!isOpen) return <Button type="link" onClick={() => open(true)}>{label}</Button>;
  async function submit() {
    setPending(true);
    setError('');
    try {
      const id = encodeURIComponent(row.id);
      const target = resource === 'shipments'
        ? { path: `/api/v1/shipments/${id}/void`, schema: ShipmentViewSchema }
        : { path: `/api/v1/receipts/${id}/void`, schema: ReceiptViewSchema };
      await apiSend<ShipmentView | ReceiptView>({ ...target, method: 'POST', body: { reason } });
      onReload();
    } catch (caught) {
      setError(apiErrorMessage(caught) ?? '记录未作废');
    } finally {
      setPending(false);
    }
  }
  return <Space wrap>
    <Input aria-label="作废原因" placeholder="填写原因" value={reason} onChange={(event) => setReason(event.target.value)} />
    <Button danger loading={isPending} disabled={reason.trim() === ''} onClick={() => { void submit(); }}>确认作废</Button>
    <Button onClick={() => { open(false); setError(''); }}>取消</Button>
    {error === '' ? null : <Typography.Text type="danger">{error}</Typography.Text>}
  </Space>;
}
