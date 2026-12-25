import { readSnapshot } from '../read-snapshot.js';
import { LANES, LINE_STAGES, localDate, type EntityId, type KpiInput, type Lane, type LocalDate, type OrderLineLoad } from '@sw/domain';
import { entityId, entityIdOrNull } from '../../mappers/id.js';
import type { PerformanceFacts, PerformanceReadModel, PerformanceView } from '../../../../application/src/ports/performance-read-model.js';
import type { StuckReadModel } from '../../../../application/src/ports/stuck-read-model.js';
import type { AppDatabase } from '../../client.js';
import { instant, instantOrNull } from '../../mappers/time.js';
import { recordsByBatch, toBatchFacts } from './batch.js';
import { loadSources } from './sources.js';
import { readStuck } from './stuck.js';

type Clock = { today(): LocalDate };

type PerformanceContext = { readonly db: AppDatabase; readonly clock: Clock; readonly timeZone: string };

export function performanceInSnapshot({ db, clock, timeZone }: PerformanceContext): PerformanceReadModel {
  return {
    load: (query, view) => loadFacts(db, { clock, timeZone, lane: query.lane, from: query.from, to: query.to, view }),
  };
}

export function performanceQueries({ db, clock, timeZone }: PerformanceContext): PerformanceReadModel & StuckReadModel {
  return {
    load: (query, view) => readSnapshot(db, (tx) => performanceInSnapshot({ db: tx, clock, timeZone }).load(query, view)),
    withStuckSnapshot: (scope, read) => readSnapshot(db, (tx) => readStuck({ db: tx, scope, today: clock.today(), timeZone }, read)),
  };
}

async function loadFacts(db: AppDatabase, ctx: { readonly clock: Clock; readonly timeZone: string; readonly lane: Lane | undefined; readonly from: LocalDate; readonly to: LocalDate; readonly view: PerformanceView }): Promise<PerformanceFacts> {
  const { batchRows, lineRows, supplierRows, buyerRows, records, changeRows, exceptionRows, followRows, partyRows, userRows } = await loadSources(db, ctx);
  const lookup = recordsByBatch(records);
  const batchSources = batchRows.map(({ row, line, order }) => {
    const kpi = toBatchFacts({ row, line, order, records: lookup(row.id) });
    return { kpi, label: { seq: row.seq, poRaw: order.poRaw, nameRaw: line.nameRaw, orderLineId: line.id } };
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
