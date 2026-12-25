import { importPresenceMatches, type ImportBatch, type LatestImportPresence } from '@sw/domain';
import type { ImportBatchRepository, PoMasterPresenceRow } from '../../ports/import-batch-repository.js';
import type { ImportedOrderLineChange, OrderLineRepository } from '../../ports/order-line-repository.js';
import { appliedPoMasterBatches } from './po-existing.js';

export async function refreshLatestImportPresence(input: {
  readonly batch: ImportBatch;
  readonly imports: ImportBatchRepository;
  readonly orderLines: OrderLineRepository;
  readonly present: ReadonlySet<string>;
  readonly at: string;
}): Promise<void> {
  const rows = await input.imports.listPoMasterPresence?.() ?? await legacyPresence(input);
  const changes: ImportedOrderLineChange[] = [];
  for (const line of rows) {
    const isPresent = input.present.has(line.id);
    const isSameSource = isPresent || (line.source !== null && line.source.factoryPartyId === input.batch.factoryPartyId);
    const presence = presenceFor({ coverage: input.batch.coverage ?? 'full_snapshot', isPresent, isSameSource });
    if (importPresenceMatches(line, presence)) continue;
    changes.push({ id: line.id, patch: { latestImportPresence: presence, updatedAt: input.at } });
  }
  if (changes.length > 0) await input.orderLines.updateImportedMany(changes);
}

async function legacyPresence(input: { readonly imports: ImportBatchRepository; readonly orderLines: OrderLineRepository }): Promise<readonly PoMasterPresenceRow[]> {
  const lines = (await input.orderLines.listAll?.() ?? []).filter((line) => line.origin === 'import_po_master');
  const batches = [...await appliedPoMasterBatches(input.imports)].sort((left, right) => {
    const time = (right.committedAt ?? right.updatedAt).localeCompare(left.committedAt ?? left.updatedAt);
    return time || right.id.localeCompare(left.id);
  });
  const latest = new Map<string, ImportBatch>();
  for (const batch of batches) {
    for (const row of await input.imports.listRows(batch.id)) {
      if (row.targetId !== null && row.action !== 'skip' && row.action !== 'conflict' && !latest.has(row.targetId)) {
        latest.set(row.targetId, batch);
      }
    }
  }
  return lines.map((line) => ({ ...line, source: latest.get(line.id) ?? null }));
}

function presenceFor(input: { readonly coverage: 'full_snapshot' | 'partial'; readonly isPresent: boolean; readonly isSameSource: boolean }): LatestImportPresence {
  if (!input.isSameSource) return 'not_applicable';
  if (input.coverage === 'partial') return 'unknown';
  return input.isPresent ? 'present' : 'missing';
}
