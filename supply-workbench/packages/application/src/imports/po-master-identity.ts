import { poMasterBaseKey, poMasterCandidateKey, type ImportRow } from '@sw/domain';
import type { PoMasterParsed, PoMasterPayload } from '../ports/parsed-rows.js';
import { StateConflictError } from '../shared/errors.js';
import { procurementSourceKey } from '../shared/procurement-source.js';
import type { CommitContext } from './commit/context.js';

export function poMasterLegacyKey(row: Pick<ImportRow, 'sheetName' | 'rowNo'>): string {
  return `${row.sheetName}:${row.rowNo}`;
}

export function poPreviewKeys(rows: PoMasterParsed['rows']): ReadonlyMap<number, string> {
  const seen = new Map<string, number>();
  const keys = new Map<number, string>();
  for (const row of rows) {
    if (row.skipReason === null) keys.set(row.rowNo, nextKey(seen, row.payload));
  }
  return keys;
}

export function poPayloadBaseKey(payload: PoMasterPayload): string {
  return poMasterBaseKey({
    poNorm: payload.po.value?.poNorm ?? null,
    barcode: payload.barcodeRaw.value,
    nameRaw: payload.nameRaw.value,
  });
}

function nextKey(seen: Map<string, number>, payload: PoMasterPayload): string {
  const base = poPayloadBaseKey(payload);
  const previous = seen.get(base);
  const occurrence = previous === undefined ? 1 : previous + 1;
  seen.set(base, occurrence);
  return poMasterCandidateKey(base, occurrence);
}

export function poMasterKeys(ctx: CommitContext, readPayload: (row: ImportRow) => PoMasterPayload | null): ReadonlyMap<string, string> {
  if (!ctx.rows.some((row) => isRecord(row.parsed) && 'poMasterKey' in row.parsed)) return legacyKeys(ctx, readPayload);
  const keys = new Map<string, string>();
  const taken = new Set<string>();
  for (const row of ctx.rows) {
    const value = recordOf(row.parsed)?.poMasterKey;
    if (value === null && row.action === 'skip') continue;
    if (typeof value !== 'string' || value === '' || taken.has(value)) throw new StateConflictError('po_master_preview');
    keys.set(row.id, value);
    taken.add(value);
  }
  return keys;
}

function legacyKeys(ctx: CommitContext, readPayload: (row: ImportRow) => PoMasterPayload | null): ReadonlyMap<string, string> {
  const order = ctx.rows.filter((row) => row.action !== 'skip' || !row.issues.some((issue) => issue.severity === 'error'))
    .sort((a, b) => a.sheetName.localeCompare(b.sheetName) || a.rowNo - b.rowNo);
  const seen = new Map<string, number>();
  const keys = new Map<string, string>();
  const positions = new Set<string>();
  for (const row of order) {
    const payload = readPayload(row);
    if (payload === null) continue;
    const position = procurementSourceKey(row);
    if (positions.has(position)) throw new StateConflictError('po_master_preview');
    positions.add(position);
    keys.set(row.id, nextKey(seen, payload));
  }
  return keys;
}

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
