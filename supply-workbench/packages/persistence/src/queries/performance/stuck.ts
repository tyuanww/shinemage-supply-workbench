import { daysInStage, normalizeText, type BatchFulfillment, type LocalDate } from '@sw/domain';
import { and, eq, exists, inArray, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { StuckDetail, StuckScope, StuckSnapshot } from '../../../../application/src/ports/stuck-read-model.js';
import type { AppDatabase } from '../../client.js';
import { bomLines, products } from '../../schema/archive.js';
import { deliveryBatches, deliveryNotes, exceptions, orderLines, purchaseOrders, receipts, shipments } from '../../schema/orders.js';
import { parties, partyAliases, users } from '../../schema/platform.js';
import { batchFulfillmentOf, batchNoteStatus } from '../batch-delivery.js';
import { effectiveFactoryLinks } from '../factory-links/line-association.js';
import { activeFactoryBatchIds } from '../factory-links/snapshot-scope.js';
import { batchStatusOf, byBatchId, dateOrNull, openBatchStatuses } from './batch.js';

type ReadDatabase = Pick<AppDatabase, 'execute' | 'select' | 'selectDistinct' | 'selectDistinctOn'>;
type SnapshotInput = { readonly scope: StuckScope; readonly today: LocalDate; readonly timeZone: string };
type CandidateRow = {
  readonly batchId: string;
  readonly status: string;
  readonly statusChangedAt: string;
  readonly dateBuyerConfirmed: string | null;
  readonly buyerUserId: string | null;
  readonly supplierRaw: string | null;
  readonly barcodeRaw: string | null;
  readonly factoryStatus: string | null;
  readonly exceptionOpen: boolean;
};

const MAX_CACHED_STAGE_CHANGES = 1024;
const supplier = alias(parties, 'stuck_supplier');
const receiver = alias(parties, 'stuck_receiver');
const planned = { plannedQty: deliveryBatches.plannedQty, plannedUnit: deliveryBatches.plannedUnit };
const receiptEvidence = { batchId: receipts.batchId, qty: receipts.qty, fulfillment: receipts.fulfillment, voidedAt: receipts.voidedAt };

export async function readStuck<T>({ db, scope, today, timeZone }: SnapshotInput & { readonly db: ReadDatabase }, read: (snapshot: StuckSnapshot) => Promise<T>): Promise<T> {
  const activeFactoryIds = await activeFactoryBatchIds(db);
  const rows = await loadCandidates(db, { scope, activeFactoryIds });
  if (rows.length === 0) return read({ today, batches: [], details: async () => new Map() });

  const pendingAliases = rows.some((row) => row.supplierRaw !== null) ? await pendingSupplierAliases(db) : new Set<string>();
  const missingBom = rows.some((row) => row.barcodeRaw !== null) ? await barcodesWithoutBom(db) : new Set<string>();
  const fulfillment = await fulfillmentWithShipments(db, scope);
  const daysByStageChange = new Map<string, number>();
  return read({
    today,
    batches: rows.map((row) => {
      const quantity = fulfillment.get(row.batchId)?.inTransitQty;
      const stageChangedAt = row.statusChangedAt;
      const cachedDays = daysByStageChange.get(stageChangedAt);
      const age = cachedDays ?? daysInStage({ today, timeZone, stageChangedAt });
      if (cachedDays === undefined && daysByStageChange.size < MAX_CACHED_STAGE_CHANGES) daysByStageChange.set(stageChangedAt, age);
      return {
        batchId: row.batchId,
        status: batchStatusOf(row.status),
        daysInStage: age,
        dateBuyerConfirmed: dateOrNull(row.dateBuyerConfirmed),
        buyerUserId: row.buyerUserId,
        inTransit: typeof quantity === 'number' && quantity > 0,
        factoryLinked: row.factoryStatus === 'linked' || row.factoryStatus === 'manual',
        factoryUnlinked: row.factoryStatus === 'unlinked',
        exceptionOpen: row.exceptionOpen,
        supplierAliasPending: matchesNormalized(pendingAliases, row.supplierRaw),
        bomMissing: matchesNormalized(missingBom, row.barcodeRaw),
      };
    }),
    details: (batchIds) => loadDetails(db, { batchIds, fulfillment }),
  });
}

async function loadCandidates(db: ReadDatabase, { scope, activeFactoryIds }: { readonly scope: StuckScope; readonly activeFactoryIds: ReadonlySet<string> }) {
  const factory = effectiveFactoryLinks({ db, activeFactoryBatchIds: activeFactoryIds }).as('stuck_factory');
  const openException = db.select({ id: exceptions.id }).from(exceptions)
    .where(and(eq(exceptions.orderLineId, orderLines.id), eq(exceptions.status, 'open')));
  const { rows } = await db.execute<CandidateRow>(sql`
    select ${deliveryBatches.id} as "batchId",
           ${deliveryBatches.status} as "status",
           ${deliveryBatches.statusChangedAt} as "statusChangedAt",
           ${deliveryBatches.dateBuyerConfirmed} as "dateBuyerConfirmed",
           ${orderLines.buyerUserId} as "buyerUserId",
           ${purchaseOrders.supplierRaw} as "supplierRaw",
           ${orderLines.barcodeRaw} as "barcodeRaw",
           ${factory.status} as "factoryStatus",
           ${exists(openException)} as "exceptionOpen"
    from ${deliveryBatches}
    inner join ${orderLines} on ${eq(orderLines.id, deliveryBatches.orderLineId)}
    inner join ${purchaseOrders} on ${eq(purchaseOrders.id, orderLines.purchaseOrderId)}
    left join ${factory} on ${eq(factory.orderLineId, orderLines.id)}
    where ${stuckScope(scope)}
  `);
  return rows;
}

function stuckScope({ lane, supplierPartyId }: StuckScope) {
  return and(
    inArray(deliveryBatches.status, openBatchStatuses),
    lane === undefined ? undefined : eq(orderLines.lane, lane),
    supplierPartyId === undefined ? undefined : eq(purchaseOrders.supplierPartyId, supplierPartyId),
  );
}

async function pendingSupplierAliases(db: ReadDatabase) {
  const aliases = await db.selectDistinct({ normName: partyAliases.normName }).from(partyAliases).where(eq(partyAliases.status, 'pending'));
  return new Set(aliases.flatMap(({ normName }) => normName === '' ? [] : [normName]));
}

async function barcodesWithoutBom(db: ReadDatabase) {
  const productRows = await db.selectDistinct({ barcode: products.barcodeRaw }).from(products);
  if (productRows.length === 0) return new Set<string>();
  const bomRows = await db.selectDistinct({ barcode: bomLines.productBarcodeRaw }).from(bomLines);
  const withBom = new Set(bomRows.map(({ barcode }) => normalizeText(barcode)));
  return new Set(productRows.flatMap(({ barcode }) => {
    const normalized = normalizeText(barcode);
    return normalized === '' || withBom.has(normalized) ? [] : [normalized];
  }));
}

function matchesNormalized(keys: ReadonlySet<string>, value: string | null) {
  return keys.size > 0 && value !== null && keys.has(normalizeText(value));
}

function openForShipments(db: ReadDatabase, scope: StuckScope) {
  const batches = db.select({ id: deliveryBatches.id, ...planned }).from(deliveryBatches);
  if (scope.lane === undefined && scope.supplierPartyId === undefined) return batches.where(stuckScope(scope));
  return batches
    .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .where(stuckScope(scope));
}

async function fulfillmentWithShipments(db: ReadDatabase, scope: StuckScope): Promise<ReadonlyMap<string, BatchFulfillment>> {
  const open = openForShipments(db, scope).as('stuck_open');
  const active = isNull(shipments.voidedAt);
  const sentRows = await db.select({
    id: shipments.id, batchId: shipments.batchId, qty: shipments.qty, fulfillment: shipments.fulfillment, voidedAt: shipments.voidedAt,
    plannedQty: open.plannedQty, plannedUnit: open.plannedUnit,
  }).from(shipments).innerJoin(open, eq(open.id, shipments.batchId)).where(active);
  if (sentRows.length === 0) return new Map();

  const sentByBatch = byBatchId(sentRows);
  const shippedIds = JSON.stringify([...sentByBatch.keys()]);
  const received = byBatchId(await db.select(receiptEvidence).from(receipts).where(and(
    isNull(receipts.voidedAt),
    sql`${receipts.batchId} in (select jsonb_array_elements_text(${shippedIds}::jsonb))`,
  )));
  const fulfillment = new Map<string, BatchFulfillment>();
  for (const [batchId, sent] of sentByBatch) {
    const batch = sent[0];
    if (batch !== undefined) fulfillment.set(batchId, batchFulfillmentOf({ batch, sent, received: received.get(batchId) ?? [] }));
  }
  return fulfillment;
}

async function loadDetails(db: ReadDatabase, { batchIds, fulfillment }: {
  readonly batchIds: readonly string[];
  readonly fulfillment: ReadonlyMap<string, BatchFulfillment>;
}): Promise<ReadonlyMap<string, StuckDetail>> {
  if (batchIds.length === 0) return new Map();
  const rows = await db.select({
    batchId: deliveryBatches.id,
    orderLineId: deliveryBatches.orderLineId,
    seq: deliveryBatches.seq,
    ...planned,
    poRaw: purchaseOrders.poRaw,
    nameRaw: orderLines.nameRaw,
    buyerName: users.name,
    supplierPartyId: purchaseOrders.supplierPartyId,
    supplierName: supplier.displayName,
    receiverPartyId: deliveryBatches.receiverPartyId,
    receiverName: receiver.displayName,
    isLineCancelled: sql<boolean>`${orderLines.cancelledAt} is not null`,
  }).from(deliveryBatches)
    .innerJoin(orderLines, eq(orderLines.id, deliveryBatches.orderLineId))
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, orderLines.purchaseOrderId))
    .leftJoin(users, eq(users.id, orderLines.buyerUserId))
    .leftJoin(supplier, eq(supplier.id, purchaseOrders.supplierPartyId))
    .leftJoin(receiver, eq(receiver.id, deliveryBatches.receiverPartyId))
    .where(inArray(deliveryBatches.id, batchIds));
  const noteRows = await db.select({ batchId: deliveryNotes.batchId, status: deliveryNotes.status, voidedAt: deliveryNotes.voidedAt }).from(deliveryNotes)
    .where(and(inArray(deliveryNotes.batchId, batchIds), isNull(deliveryNotes.voidedAt)));
  const receiptBatchIds = batchIds.filter((id) => !fulfillment.has(id));
  const receiptRows = receiptBatchIds.length === 0 ? [] : await db.select(receiptEvidence).from(receipts)
    .where(and(inArray(receipts.batchId, receiptBatchIds), isNull(receipts.voidedAt)));
  const notes = byBatchId(noteRows);
  const received = byBatchId(receiptRows);
  return new Map(rows.map(({ batchId, plannedQty, plannedUnit, ...detail }) => [batchId, {
    ...detail,
    fulfillment: fulfillment.get(batchId) ?? batchFulfillmentOf({ batch: { plannedQty, plannedUnit }, sent: [], received: received.get(batchId) ?? [] }),
    noteStatus: batchNoteStatus(notes.get(batchId) ?? []),
  }]));
}
