import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { StateConflictError } from '@sw/application/errors';
import type { EntityId, PurchaseOrder } from '@sw/domain';
import type { FinishedImportCandidate, FinishedImportCandidateKeys, FinishedOrderRef } from '../../../application/src/ports/procurement-repository.js';
import type { AppDatabase } from '../client.js';
import { entityId } from '../mappers/id.js';
import { orderLines, purchaseOrders } from '../schema/orders.js';
import { importInsertChunks } from './import-write-chunks.js';
import { orderLineOfRow } from './order-lines.js';

const chunkSize = 2_000;
const finishedOrder = eq(purchaseOrders.lane, 'finished');
const withoutNumber = and(isNull(purchaseOrders.poRaw), eq(purchaseOrders.poFormat, 'NONE'));

export async function finishedOrdersByNumber(db: AppDatabase, poNumbers: readonly string[]): Promise<FinishedOrderRef[]> {
  const numbers = [...new Set(poNumbers.filter((number) => number !== ''))];
  const orders: FinishedOrderRef[] = [];
  for (let index = 0; index < numbers.length; index += chunkSize) {
    const rows = await db.select({ id: purchaseOrders.id, poNorm: purchaseOrders.poNorm }).from(purchaseOrders)
      .where(and(finishedOrder, inArray(purchaseOrders.poNorm, numbers.slice(index, index + chunkSize))));
    for (const { id, poNorm } of rows) {
      if (poNorm !== null) orders.push({ id: entityId(id), poNorm });
    }
  }
  return orders;
}

export async function insertFinishedOrders(db: AppDatabase, orders: readonly PurchaseOrder[]): Promise<void> {
  for (const chunk of importInsertChunks(orders)) {
    const inserted = await db.insert(purchaseOrders).values(chunk.map((order) => ({ ...order, relatedPoRaws: [...order.relatedPoRaws] })))
      .onConflictDoNothing();
    if (inserted.rowCount !== chunk.length) throw new StateConflictError('candidate_key');
  }
}

export async function finishedOrderWithoutNumber(db: AppDatabase, supplierRaw: string | null): Promise<EntityId | undefined> {
  const supplier = supplierRaw === null ? isNull(purchaseOrders.supplierRaw) : eq(purchaseOrders.supplierRaw, supplierRaw);
  const [row] = await db.select({ id: purchaseOrders.id }).from(purchaseOrders)
    .where(and(finishedOrder, withoutNumber, supplier)).limit(1);
  return row === undefined ? undefined : entityId(row.id);
}

export async function finishedImportCandidates(db: AppDatabase, candidatesByPo: FinishedImportCandidateKeys): Promise<FinishedImportCandidate[]> {
  const pairs = [...candidatesByPo].flatMap(([poNorm, keys]) => [...keys].map((key) => ({ poNorm, key })));
  const candidates: FinishedImportCandidate[] = [];
  for (let index = 0; index < pairs.length; index += chunkSize) {
    const chunk = pairs.slice(index, index + chunkSize);
    const values = sql.join(chunk.map(({ poNorm, key }) => sql`(${poNorm}::text, ${key}::text)`), sql`, `);
    const requestedPo = sql<string | null>`candidate.po_norm`;
    const rows = await db.select({ line: orderLines, poNorm: requestedPo }).from(orderLines)
      .innerJoin(purchaseOrders, eq(orderLines.purchaseOrderId, purchaseOrders.id))
      .innerJoin(sql`(values ${values}) as candidate(po_norm, key)`, and(
        eq(orderLines.candidateKey, sql`candidate.key`),
        or(eq(purchaseOrders.poNorm, requestedPo), and(isNull(requestedPo), withoutNumber)),
      ))
      .where(finishedOrder);
    candidates.push(...rows.map(({ line, poNorm }) => ({ line: orderLineOfRow(line), poNorm })));
  }
  return candidates;
}
