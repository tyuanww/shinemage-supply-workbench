import { useEffect, useState } from 'react';
import { PartyDetailSchema, type BatchView, type OrderLineDetail } from '@sw/contracts';
import { apiGetWithSignal } from '../../../shared/api/client.js';
import { formatQuantity } from '../../../shared/ui/format.js';

type RecordContextProps = {
  readonly detail: OrderLineDetail;
  readonly drawer: 'ship' | 'receipt' | 'create';
  readonly batch: BatchView | undefined;
};

export function RecordContext({ id, ...input }: RecordContextProps & { readonly id: string }) {
  const { detail, batch } = input;
  const itemName = detail.line.nameRaw?.trim();
  return (
    <section className="line-record-context" aria-label="订单与批次" id={id}>
      <dl className="line-record-identity">
        <RecordFact label="采购单号" value={detail.po.poRaw?.trim() || '无单号'} />
        {itemName ? <RecordFact label="品名" value={itemName} /> : null}
        {batch === undefined ? null : <>
          <RecordFact label="批次" value={`第 ${batch.seq} 批`} />
          <BatchReceiver key={batch.receiverPartyId} detail={detail} receiverId={batch.receiverPartyId} />
        </>}
      </dl>
      <dl className="line-record-quantities">
        {recordQuantities(input).map(({ label, value }) => <RecordFact key={label} label={label} value={value} />)}
      </dl>
    </section>
  );
}

function recordQuantities({ detail, drawer, batch }: RecordContextProps) {
  if (drawer === 'create') return [
    { label: '订单量', value: quantityText(detail.line.qtyOrdered, detail.line.unit) },
    { label: '已有批次', value: `${detail.batches.length} 批` },
  ];
  const facts = batch?.fulfillment;
  const unit = facts?.unit;
  if (drawer === 'receipt') return [
    { label: '在途待收', value: quantityText(facts?.inTransitQty, unit) },
    { label: '实收', value: quantityText(facts?.receivedQty, unit) },
  ];
  return [{ label: '未发量', value: quantityText(facts?.unshippedQty, unit) }];
}

function RecordFact({ label, value }: { readonly label: string; readonly value: string }) {
  return <div><dt>{label}</dt><dd>{value}</dd></div>;
}

function BatchReceiver({ detail, receiverId }: { readonly detail: OrderLineDetail; readonly receiverId: string }) {
  const line = detail.line;
  const knownName = [line.receiver, line.factory, line.supplier]
    .find((party) => party?.id === receiverId && party.displayName?.trim())?.displayName;
  const [readName, setReadName] = useState('正在读取');
  useEffect(() => {
    if (knownName) return;
    const controller = new AbortController();
    void apiGetWithSignal({
      path: `/api/v1/parties/${encodeURIComponent(receiverId)}`,
      schema: PartyDetailSchema,
      signal: controller.signal,
    }).then(({ party }) => {
      if (!controller.signal.aborted) setReadName(party.displayName);
    }).catch(() => {
      if (!controller.signal.aborted) setReadName(`名称待核（${receiverId}）`);
    });
    return () => controller.abort();
  }, [knownName, receiverId]);
  return <RecordFact label="收货方" value={knownName ?? readName} />;
}

function quantityText(value: number | null | undefined, unit: string | null | undefined) {
  if (value == null) return '待核';
  return [formatQuantity(value), unit].filter(Boolean).join(' ');
}
