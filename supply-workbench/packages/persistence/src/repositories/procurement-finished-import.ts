import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { FinishedImportCandidate, FinishedImportPurchases, FinishedImportRequest } from '../../../application/src/ports/procurement-repository.js';
import type { AppDatabase } from '../client.js';
import { orderLines, purchaseOrders } from '../schema/orders.js';
import { orderLineOfRow } from './order-lines.js';
import { purchaseOrderOfRow } from './purchase-orders.js';

const chunkSize = 2_000;
const finishedOrder = eq(purchaseOrders.lane, 'finished');
const withoutNumber = and(isNull(purchaseOrders.poRaw), eq(purchaseOrders.poFormat, 'NONE'));

export async function finishedForImport(db: AppDatabase, input: FinishedImportRequest): Promise<FinishedImportPurchases> {
  const numberedOrders = [];
  for (let index = 0; index < input.poNumbers.length; index += chunkSize) {
    const rows = await db.select().from(purchaseOrders)
      .where(and(finishedOrder, inArray(purchaseOrders.poNorm, input.poNumbers.slice(index, index + chunkSize))));
    numberedOrders.push(...rows.map(purchaseOrderOfRow));
  }

  const blankOrders = [];
  for (let index = 0; index < input.blankSuppliers.length; index += chunkSize) {
    const suppliers = input.blankSuppliers.slice(index, index + chunkSize);
    const named = suppliers.filter((supplier) => supplier !== null);
    const rows = await db.select().from(purchaseOrders).where(and(finishedOrder, withoutNumber, or(
      suppliers.includes(null) ? isNull(purchaseOrders.supplierRaw) : undefined,
      inArray(purchaseOrders.supplierRaw, named),
    )));
    blankOrders.push(...rows.map(purchaseOrderOfRow));
  }

  return { numberedOrders, blankOrders, candidates: await finishedCandidates(db, input.candidatesByPo) };
}

async function finishedCandidates(db: AppDatabase, candidatesByPo: FinishedImportRequest['candidatesByPo']): Promise<FinishedImportCandidate[]> {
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
