import type { ImportExisting, PoMasterParsed } from '../../../../application/src/ports/parsed-rows.js';
import { cellIssue } from '@sw/domain';
import { poMasterLegacyKey, poPreviewKeys } from '../../../../application/src/imports/po-master-identity.js';
import { samePoMasterPayload } from '../../../../application/src/imports/po-master-payload.js';

type ExistingRow = ImportExisting['poMaster'][number];
type DiffRow = PoMasterParsed['rows'][number];

export function diffPoMaster(parsed: PoMasterParsed, existing: ImportExisting): PoMasterParsed {
  const keys = poPreviewKeys(parsed.rows);
  const byKey = new Map<string, ExistingRow | 'ambiguous'>();
  for (const item of existing.poMaster) {
    byKey.set(item.candidateKey, byKey.has(item.candidateKey) ? 'ambiguous' : item);
  }
  return { ...parsed, rows: parsed.rows.map((row) => mark({ row, key: keys.get(row.rowNo), byKey })) };
}

function mark({ row, key, byKey }: {
  readonly row: DiffRow;
  readonly key: string | undefined;
  readonly byKey: ReadonlyMap<string, ExistingRow | 'ambiguous'>;
}): DiffRow {
  const identified = { ...row, poMasterKey: key ?? null };
  if (row.skipReason !== null) return { ...identified, action: 'skip' };
  const primary = key === undefined ? undefined : byKey.get(key);
  const legacy = byKey.get(poMasterLegacyKey(row));
  const hit = primary ?? legacy;
  if (hit === undefined) return { ...identified, action: 'create' };
  if (hit === 'ambiguous' || (legacy !== undefined && legacy !== hit)) return conflict(identified, key);
  return {
    ...identified,
    action: samePoMasterPayload(hit.values, row.payload) ? 'unchanged' : 'update',
    comparedPayload: hit.values,
  };
}

function conflict(row: DiffRow, key: string | undefined): DiffRow {
  if (row.issues.some((issue) => issue.code === 'KEY_AMBIGUOUS_EXISTING')) return { ...row, action: 'conflict' };
  return { ...row, action: 'conflict', issues: [...row.issues, cellIssue({ code: 'KEY_AMBIGUOUS_EXISTING', raw: key ?? null })] };
}
