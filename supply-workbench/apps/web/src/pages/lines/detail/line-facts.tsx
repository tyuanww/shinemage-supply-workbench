import type { ReactNode } from 'react';
import type { BatchView } from '@sw/contracts';
import { formatDateTime, formatQuantity } from '../../../shared/ui/format.js';
import './line-facts.css';

export function LineFact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

export function LineDate({ date, missing = '未填写' }: { readonly date: string | null; readonly missing?: string }) {
  return date === null ? <span className="line-fact-muted">{missing}</span> : <time dateTime={date}>{date}</time>;
}

export function LineTimestamp({ at }: { readonly at: string | null }) {
  const text = formatDateTime(at);
  return at === null || text === null ? <span className="line-fact-muted">时间无法识别</span> : <time dateTime={at}>{text}</time>;
}

export function lineQuantity(value: number | null, unit: string | null) {
  return value === null ? '待核' : [formatQuantity(value), unit].filter(Boolean).join(' ');
}

export function BatchDeliveryDates({ batch, shouldShowFirstConfirmation = false }: {
  readonly batch: BatchView;
  readonly shouldShowFirstConfirmation?: boolean;
}) {
  return <dl className="line-facts">
    <LineFact label="采购确认到货日"><LineDate date={batch.dateBuyerConfirmed} /></LineFact>
    {shouldShowFirstConfirmation ? <LineFact label="首次采购确认到货日"><LineDate date={batch.firstConfirmedDate} /></LineFact> : null}
    <LineFact label="代工厂需求日"><LineDate date={batch.dateFactoryRequired} /></LineFact>
    <LineFact label="供应商承诺日"><LineDate date={batch.dateSupplierPromised} /></LineFact>
  </dl>;
}

export function BatchDeliveryQuantities({ batch }: { readonly batch: BatchView }) {
  const facts = batch.fulfillment;
  const unit = facts?.unit ?? null;
  return <>
    <dl className="line-facts line-facts-quantities">
      <LineFact label="计划">{lineQuantity(batch.plannedQty, unit)}</LineFact>
      <LineFact label="未发">{lineQuantity(facts?.unshippedQty ?? null, unit)}</LineFact>
      <LineFact label="在途待收">{lineQuantity(facts?.inTransitQty ?? null, unit)}</LineFact>
      <LineFact label="实收">{lineQuantity(facts === undefined ? batch.receivedQty : facts.receivedQty, unit)}</LineFact>
    </dl>
    {unit === null ? <p className="line-fact-warning">{facts === undefined ? '计划单位待核' : '计划单位未填'}</p> : null}
  </>;
}
