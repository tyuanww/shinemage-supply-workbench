import { sql } from 'drizzle-orm';
import { NotFoundError } from '@sw/application/errors';
import type { ImportedOrderLineChange } from '../../../application/src/ports/order-line-repository.js';
import type { AppDatabase } from '../client.js';
import { numberToDb } from '../mappers/number.js';
import { orderLines } from '../schema/orders.js';
import { lockImportTargets } from './import-line-locks.js';
import { importWriteChunks } from './import-write-chunks.js';

export async function updateImportedMany(db: AppDatabase, changes: readonly ImportedOrderLineChange[]): Promise<void> {
  if (changes.length === 0) return;
  await lockImportTargets(db, changes.map(({ id }) => id).sort());
  for (const run of uniqueChangeRuns(changes)) {
    for (const chunk of importWriteChunks(run)) {
      await updateChunk(db, chunk);
    }
  }
}

function* uniqueChangeRuns(changes: readonly ImportedOrderLineChange[]) {
  let start = 0;
  const ids = new Set<string>();
  for (const [index, { id }] of changes.entries()) {
    if (ids.has(id)) {
      yield changes.slice(start, index);
      start = index;
      ids.clear();
    }
    ids.add(id);
  }
  if (start < changes.length) yield changes.slice(start);
}

async function updateChunk(db: AppDatabase, chunk: readonly ImportedOrderLineChange[]): Promise<void> {
  const { rows } = await db.execute<{ id: string }>(sql`
    update ${orderLines}
    set barcode_raw = case when patch.has_barcode then patch.barcode_raw else ${orderLines.barcodeRaw} end,
        current_snapshot_id = case when patch.has_snapshot then patch.current_snapshot_id else ${orderLines.currentSnapshotId} end,
        latest_import_presence = case when patch.has_presence then patch.latest_import_presence else ${orderLines.latestImportPresence} end,
        missing_in_latest_import = case when patch.has_presence then patch.latest_import_presence = 'missing' else ${orderLines.missingInLatestImport} end,
        name_raw = case when patch.has_name then patch.name_raw else ${orderLines.nameRaw} end,
        qty_ordered = case when patch.has_qty then patch.qty_ordered else ${orderLines.qtyOrdered} end,
        unit = case when patch.has_unit then patch.unit else ${orderLines.unit} end,
        updated_at = greatest(${orderLines.updatedAt}, patch.updated_at)
    from (values ${sql.join(chunk.map(patchRow), sql`, `)}) as patch (
      id, updated_at, has_barcode, barcode_raw, has_snapshot, current_snapshot_id,
      has_presence, latest_import_presence, has_name, name_raw, has_qty, qty_ordered, has_unit, unit
    )
    where ${orderLines.id} = patch.id
    returning ${orderLines.id}
  `);
  const savedIds = new Set(rows.map(({ id }) => id));
  const missing = chunk.find(({ id }) => !savedIds.has(id));
  if (missing !== undefined) throw new NotFoundError('订单行', missing.id);
}

function patchRow({ id, patch }: ImportedOrderLineChange) {
  const qtyOrdered = patch.qtyOrdered === undefined ? undefined : numberToDb(patch.qtyOrdered);
  return sql`(
    ${id}::text,
    ${patch.updatedAt}::timestamptz,
    ${optionalValue(patch.barcodeRaw)}::text,
    ${optionalValue(patch.currentSnapshotId)}::text,
    ${optionalValue(patch.latestImportPresence)}::text,
    ${optionalValue(patch.nameRaw)}::text,
    ${optionalValue(qtyOrdered)}::numeric,
    ${optionalValue(patch.unit)}::text
  )`;
}

function optionalValue(value: string | null | undefined) {
  return sql`${value !== undefined}::boolean, ${value ?? null}`;
}
