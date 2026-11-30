import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { ProcurementCaptureSchema, type ProcurementCapture, type ProcurementPeriod as ProofPeriod, type ProcurementStagedPage as StagedPage } from '../../../../packages/contracts/src/procurement-api-evidence.js';
import { checkpoint, parsePage, sha256 } from '../../../../tools/reconcile/procurement-api-evidence.js';

export { ProcurementPeriodSchema as ProofPeriodSchema } from '../../../../packages/contracts/src/procurement-api-evidence.js';
export type { ProcurementComparisonRow as ProofRow, ProcurementPeriod as ProofPeriod, ProcurementSourceRow as ProofSourceRow } from '../../../../packages/contracts/src/procurement-api-evidence.js';
export { compareProcurementRows as compareProofRows } from '../../../../tools/reconcile/procurement-api-evidence.js';

export async function pullProofPages(input: {
  readonly endpoint: URL;
  readonly journal: string;
  readonly expected: ProofPeriod;
  readonly timeoutMs?: number;
}): Promise<readonly StagedPage[]> {
  checkLoopback(input.endpoint);
  const source = input.endpoint.href;
  const records = await readProofJournal(input.journal, source);
  let { snapshot, cursor } = checkpoint(records, input.expected);
  if (records.length > 0 && cursor === null) return records;

  const requested = new Set(records.map((record) => record.cursor));
  do {
    const raw = await requestPage({ base: input.endpoint, cursor, timeoutMs: input.timeoutMs ?? 5_000 });
    const decoded = parsePage(raw, { expected: input.expected, snapshot });
    requested.add(cursor);
    if (decoded.nextCursor !== null && requested.has(decoded.nextCursor)) throw new Error('PAGINATION_CYCLE');
    const record = { cursor, raw, sha256: sha256(raw) };
    await saveJournal(input.journal, { source, records: [...records, record] });
    records.push(record);
    snapshot = decoded.snapshot;
    cursor = decoded.nextCursor;
  } while (cursor !== null);
  return records;
}

function checkLoopback(endpoint: URL): void {
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.port === '') {
    throw new Error('SYNTHETIC_LOOPBACK_ONLY');
  }
}

async function requestPage({ base, cursor, timeoutMs }: {
  readonly base: URL; readonly cursor: string | null; readonly timeoutMs: number;
}): Promise<string> {
  const request = new URL(base);
  if (cursor !== null) request.searchParams.set('cursor', cursor);
  const response = await fetch(request, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`UPSTREAM_${response.status}`);
  }
  return response.text();
}

export async function readProofJournal(path: string, expectedSource?: string): Promise<StagedPage[]> {
  let journal: ProcurementCapture;
  try { journal = ProcurementCaptureSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  if (expectedSource !== undefined && journal.source !== expectedSource) throw new Error('STAGE_SOURCE_MISMATCH');
  return journal.records;
}

async function saveJournal(path: string, journal: ProcurementCapture): Promise<void> {
  const temporary = path + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(journal), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}
