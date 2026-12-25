import { and, eq, isNull, or, sql } from 'drizzle-orm';
import type { EntityId } from '@sw/domain';
import type { FinishedImportCandidate, FinishedImportCandidateKeys } from '../../../application/src/ports/procurement-repository.js';
import type { AppDatabase } from '../client.js';
import { entityId } from '../mappers/id.js';
import { orderLines, purchaseOrders } from '../schema/orders.js';
import { orderLineOfRow } from './order-lines.js';

const chunkSize = 2_000;
const finishedOrder = eq(purchaseOrders.lane, 'finished');
const withoutNumber = and(isNull(purchaseOrders.poRaw), eq(purchaseOrders.poFormat, 'NONE'));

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
