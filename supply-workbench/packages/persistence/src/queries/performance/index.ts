import { LANES, LINE_STAGES, localDate, normalizeText, type EntityId, type KpiInput, type Lane, type LocalDate, type OrderLineLoad } from '@sw/domain';
import { entityId, entityIdOrNull } from '../../mappers/id.js';
import type { PerformanceFacts, PerformanceReadModel, PerformanceView } from '../../../../application/src/ports/performance-read-model.js';
import type { AppDatabase } from '../../client.js';
import { instant, instantOrNull } from '../../mappers/time.js';
import type { EffectiveFactoryLink } from '../factory-links/line-association.js';
import { recordsByBatch, toBatchFacts } from './batch.js';
import { loadSources } from './sources.js';

type Clock = { today(): LocalDate };

export function performanceQueries({ db, clock, timeZone }: { readonly db: AppDatabase; readonly clock: Clock; readonly timeZone: string }): PerformanceReadModel {
  return {
    load: (query, view) => loadFacts(db, { clock, timeZone, lane: query.lane, from: query.from, to: query.to, view }),
  };
}

async function loadFacts(db: AppDatabase, ctx: { readonly clock: Clock; readonly timeZone: string; readonly lane: Lane | undefined; readonly from: LocalDate; readonly to: LocalDate; readonly view: PerformanceView }): Promise<PerformanceFacts> {
  const { batchRows, lineRows, supplierRows, buyerRows, records, changeRows, exceptionRows, factoryLinkRows, followRows, partyRows, userRows, aliasRows, productRows, bomRows } = await loadSources(db, ctx);
  const lookup = recordsByBatch(records);
  const shouldIncludeBatchDelivery = ctx.view === 'stuck';
  const batchSources = batchRows.map(({ row, line, order }) => {
    const { kpi, delivery } = toBatchFacts({ row, line, order, records: lookup(row.id), includeBatchDelivery: shouldIncludeBatchDelivery });
    return { kpi, delivery, label: { seq: row.seq, poRaw: order.poRaw, nameRaw: line.nameRaw, orderLineId: line.id } };
  });
  return {
    kpi: {
      today: ctx.clock.today(),
      timeZone: ctx.timeZone,
      from: ctx.from,
      to: ctx.to,
      batches: batchSources.map(({ kpi }) => kpi),
      lines: lineRows.flatMap(lineLoad),
      dateChanges: changeRows.map(dateChangeOf),
      exceptions: exceptionRows.map(exceptionOf),
    },
    supplierIds: supplierRows.flatMap(({ id }) => id === null ? [] : [entityId(id)]),
    buyerIds: buyerRows.flatMap(({ id }) => id === null ? [] : [entityId(id)]),
    followUps: followRows.map((row) => ({ buyerUserId: entityId(row.createdBy), on: localDate(row.on) })),
    partyNames: Object.fromEntries(partyRows.map((row) => [row.id, row.displayName])),
    buyerNames: Object.fromEntries(userRows.map((row) => [row.id, row.name])),
    batchLabels: Object.fromEntries(batchSources.map(({ kpi, label }) => [kpi.id, label])),
    ...(shouldIncludeBatchDelivery ? { batchDelivery: Object.fromEntries(batchSources.flatMap(({ kpi, delivery }) => delivery === undefined ? [] : [[kpi.id, delivery]])) } : {}),
    linkedFactoryOrderLineIds: linkedFactoryLineIds(factoryLinkRows),
    unlinkedFactoryOrderLineIds: unlinkedFactoryLineIds(factoryLinkRows),
    openExceptionOrderLineIds: openExceptionLineIds(exceptionRows),
    pendingSupplierAliasOrderLineIds: pendingSupplierAliasLineIds({ aliasRows, batchRows }),
    bomMissingOrderLineIds: bomMissingLineIds({ batchRows, productRows, bomRows }),
  };
}

type Sources = Awaited<ReturnType<typeof loadSources>>;

function dateChangeOf(row: Sources['changeRows'][number]): KpiInput['dateChanges'][number] {
  const lane = row.orderId === null ? null : known(LANES, row.lane);
  return {
    field: 'dateBuyerConfirmed', changedAt: instant(row.changedAt), isFirstSet: false,
    supplierPartyId: entityIdOrNull(row.supplierPartyId), ...(lane === null ? {} : { lane }),
  };
}

function exceptionOf(row: Sources['exceptionRows'][number]): KpiInput['exceptions'][number] {
  const lane = known(LANES, row.lane);
  return {
    status: row.status === 'closed' ? 'closed' : 'open',
    openedAt: instant(row.createdAt),
    closedAt: instantOrNull(row.closedAt),
    buyerUserId: resolveExceptionBuyer({
      lineBuyerUserId: row.lineBuyerUserId,
      batchBuyerUserId: row.batchOrderId === null ? null : row.batchBuyerUserId,
    }),
    supplierPartyId: entityIdOrNull(row.supplierPartyId),
    ...(lane === null ? {} : { lane }),
  };
}

function linkedFactoryLineIds(rows: readonly EffectiveFactoryLink[]): ReadonlySet<string> {
  return new Set(rows.flatMap((row) => (row.status === 'linked' || row.status === 'manual' ? [row.orderLineId] : [])));
}

function unlinkedFactoryLineIds(rows: readonly EffectiveFactoryLink[]): ReadonlySet<string> {
  return new Set(rows.flatMap((row) => (row.status === 'unlinked' ? [row.orderLineId] : [])));
}

function openExceptionLineIds(rows: Sources['exceptionRows']): ReadonlySet<string> {
  return new Set(rows.flatMap((row) => (row.status === 'open' ? [row.orderLineId] : [])));
}

/** 与别名审核同一套 normalizeText：待审核别名的 normName 命中采购单供应商原文的订单行。 */
function pendingSupplierAliasLineIds(input: {
  readonly aliasRows: Sources['aliasRows'];
  readonly batchRows: Sources['batchRows'];
}): ReadonlySet<string> {
  const pending = new Set(input.aliasRows.map((row) => row.normName));
  if (pending.size === 0) return new Set();
  return new Set(input.batchRows.flatMap(({ line, order }) => {
    const supplier = order.supplierRaw === null ? '' : normalizeText(order.supplierRaw);
    return supplier !== '' && pending.has(supplier) ? [line.id] : [];
  }));
}

/** 产品档案有条码但 bom_lines 没有该条码的任何行时，订单行算产品缺 BOM。 */
function bomMissingLineIds(input: {
  readonly batchRows: Sources['batchRows'];
  readonly productRows: Sources['productRows'];
  readonly bomRows: Sources['bomRows'];
}): ReadonlySet<string> {
  const barcodesWithBom = new Set(input.bomRows.map((row) => normalizeText(row.productBarcodeRaw)));
  const productsWithoutBom = new Set(input.productRows.flatMap((row) => {
    const barcode = normalizeText(row.barcodeRaw);
    if (barcode === '' || barcodesWithBom.has(barcode)) return [];
    return [barcode];
  }));
  if (productsWithoutBom.size === 0) return new Set();
  return new Set(input.batchRows.flatMap(({ line }) => {
    const barcode = line.barcodeRaw === null ? '' : normalizeText(line.barcodeRaw);
    return barcode !== '' && productsWithoutBom.has(barcode) ? [line.id] : [];
  }));
}

export function resolveExceptionBuyer(input: { readonly lineBuyerUserId: string | null | undefined; readonly batchBuyerUserId: string | null | undefined }): EntityId | null {
  return entityIdOrNull(input.lineBuyerUserId ?? input.batchBuyerUserId ?? null);
}

function lineLoad(row: Sources['lineRows'][number]): OrderLineLoad[] {
  const lane = known(LANES, row.lane);
  const stage = known(LINE_STAGES, row.stage);
  if (lane === null || stage === null) return [];
  return [{
    id: entityId(row.id),
    buyerUserId: entityIdOrNull(row.buyerUserId),
    lane,
    stage,
  }];
}

function known<T extends string>(values: readonly T[], value: string | null): T | null {
  for (const item of values) if (item === value) return item;
  return null;
}
