import type { ParsedRow, PoMasterPayload } from '../../../../application/src/ports/parsed-rows.js';
import { cellIssue } from '@sw/domain';
import { poPayloadBaseKey } from '../../../../application/src/imports/po-master-identity.js';

export function markDuplicates(rows: readonly ParsedRow<PoMasterPayload>[]): ParsedRow<PoMasterPayload>[] {
  const duplicated = duplicateBases(rows);
  return rows.map((row) => withDuplicate(row, duplicated));
}

function withDuplicate(row: ParsedRow<PoMasterPayload>, duplicated: ReadonlySet<string>): ParsedRow<PoMasterPayload> {
  const base = poPayloadBaseKey(row.payload);
  if (!duplicated.has(base)) return row;
  return { ...row, issues: [...row.issues, cellIssue({ code: 'KEY_DUPLICATE_IN_FILE', raw: base })] };
}

function duplicateBases(rows: readonly ParsedRow<PoMasterPayload>[]): Set<string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const base = poPayloadBaseKey(row.payload);
    counts.set(base, (counts.get(base) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count > 1).map(([base]) => base));
}
