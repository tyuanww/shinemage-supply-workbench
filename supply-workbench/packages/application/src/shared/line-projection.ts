import { projectLine, type DeliveryBatch, type OrderLine } from '@sw/domain';
import { StateConflictError } from './errors.js';
import type { UnitOfWorkStores } from '../ports/unit-of-work.js';

type ProjectionStores = Pick<UnitOfWorkStores, 'batches' | 'orderLines'>;

const PROJECTION_CHUNK_SIZE = 500;

export async function refreshLineProjection(tx: ProjectionStores, lineIds: readonly string[]): Promise<void> {
  for (const lineId of lineIds) {
    const line = await tx.orderLines.get(lineId);
    const batches = await tx.batches.listByOrderLine(lineId);
    await saveLineProjection(tx.orderLines, { line, batches });
  }
}

export async function refreshLockedLineProjections(tx: ProjectionStores, lockedLines: readonly OrderLine[]): Promise<void> {
  for (let start = 0; start < lockedLines.length; start += PROJECTION_CHUNK_SIZE) {
    const lines = lockedLines.slice(start, start + PROJECTION_CHUNK_SIZE);
    const batches = await tx.batches.listByOrderLines(lines.map((line) => line.id));
    const batchesByLine = groupBatchesByLine(batches);
    for (const line of lines) {
      await saveLineProjection(tx.orderLines, { line, batches: batchesByLine.get(line.id) ?? [] });
    }
  }
}

function groupBatchesByLine(batches: readonly DeliveryBatch[]): ReadonlyMap<string, readonly DeliveryBatch[]> {
  const batchesByLine = new Map<string, DeliveryBatch[]>();
  for (const batch of batches) {
    const group = batchesByLine.get(batch.orderLineId) ?? [];
    group.push(batch);
    batchesByLine.set(batch.orderLineId, group);
  }
  return batchesByLine;
}

async function saveLineProjection(orderLines: ProjectionStores['orderLines'], { line, batches }: { readonly line: OrderLine; readonly batches: readonly DeliveryBatch[] }): Promise<void> {
  const projection = projectLine(line, batches);
  if (isSameProjection(line, projection)) return;
  const next = { ...line, ...projection };
  if (orderLines.saveConditional === undefined) {
    await orderLines.save(next);
    return;
  }
  if (!await orderLines.saveConditional(next, line.updatedAt)) throw new StateConflictError('order_line.updated_at');
}

function isSameProjection(line: OrderLine, projection: ReturnType<typeof projectLine>): boolean {
  return line.stage === projection.stage
    && line.stageChangedAt === projection.stageChangedAt
    && line.nextDueBatchId === projection.nextDueBatchId
    && line.nextDueDate === projection.nextDueDate;
}
