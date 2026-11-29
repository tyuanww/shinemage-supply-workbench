import { createHash, randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { z } from 'zod';

const businessFields = z.strictObject({
  po: z.string().min(1), barcode: z.string().min(1), name: z.string().min(1),
  quantity: z.number().nonnegative(), unit: z.string().min(1).nullable(), status: z.string().min(1),
});
const sourceRow = businessFields.extend({ externalId: z.string().min(1), version: z.string().min(1) });
export const ProofPeriodSchema = z.strictObject({ scope: z.string().min(1), from: z.iso.date(), through: z.iso.date() });
const page = ProofPeriodSchema.extend({
  snapshot: z.string().min(1),
  nextCursor: z.string().min(1).nullable(),
  rows: z.array(sourceRow),
});
const stagedPage = z.strictObject({
  cursor: z.string().min(1).nullable(), raw: z.string(), sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
const journalSchema = z.strictObject({ source: z.string(), records: z.array(stagedPage) });

export type ProofPeriod = z.infer<typeof ProofPeriodSchema>;
export type ProofRow = z.infer<typeof businessFields>;
export type ProofSourceRow = z.infer<typeof sourceRow>;
type SourcePage = z.infer<typeof page>;
type StagedPage = z.infer<typeof stagedPage>;
type PageContext = { readonly expected: ProofPeriod; readonly snapshot: string | undefined };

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

function checkpoint(records: readonly StagedPage[], expected: ProofPeriod) {
  let snapshot: string | undefined;
  let cursor: string | null = null;
  const pages: SourcePage[] = [];
  const seen = new Set<string | null>();
  for (const record of records) {
    if (sha256(record.raw) !== record.sha256 || record.cursor !== cursor || seen.has(cursor)) {
      throw new Error('STAGE_CORRUPT');
    }
    const decoded = parsePage(record.raw, { expected, snapshot });
    pages.push(decoded);
    seen.add(cursor);
    snapshot = decoded.snapshot;
    cursor = decoded.nextCursor;
  }
  if (cursor !== null && seen.has(cursor)) throw new Error('PAGINATION_CYCLE');
  return { snapshot, cursor, pages };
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

function parsePage(raw: string, { expected, snapshot }: PageContext): SourcePage {
  const decoded = page.parse(JSON.parse(raw));
  if (decoded.scope !== expected.scope || decoded.from !== expected.from || decoded.through !== expected.through) {
    throw new Error('SCOPE_OR_PERIOD_MISMATCH');
  }
  if (snapshot !== undefined && decoded.snapshot !== snapshot) throw new Error('SNAPSHOT_CHANGED');
  return decoded;
}

export async function readProofJournal(path: string, expectedSource?: string): Promise<StagedPage[]> {
  let journal: z.infer<typeof journalSchema>;
  try { journal = journalSchema.parse(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
  if (expectedSource !== undefined && journal.source !== expectedSource) throw new Error('STAGE_SOURCE_MISMATCH');
  return journal.records;
}

async function saveJournal(path: string, journal: z.infer<typeof journalSchema>): Promise<void> {
  const temporary = path + '.' + randomUUID();
  try {
    await writeFile(temporary, JSON.stringify(journal), { flag: 'wx', mode: 0o600 });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function compareProofRows(excel: readonly ProofRow[], input: {
  readonly staged: readonly StagedPage[]; readonly expected: ProofPeriod;
}) {
  const { pages, cursor } = checkpoint(input.staged, input.expected);
  if (pages.length === 0 || cursor !== null) throw new Error('INCOMPLETE_API_SNAPSHOT');
  const deduplicated = collectSourceRows(pages);
  const source = uniqueBusinessRows([...deduplicated.rows.values()]);
  const reference = uniqueBusinessRows(excel);
  const differences = [
    ...[...reference].flatMap(([key, prior]) => compareRow(key, { excel: prior, api: source.get(key) })),
    ...[...source.keys()].filter((key) => !reference.has(key)).map((key) => ({ kind: 'unexpected_from_api', key })),
  ];
  return {
    aligned: differences.length === 0, distinctApiRows: source.size, replayedApiRows: deduplicated.replayed,
    differences, excelTotalsByUnit: totalsByUnit(reference.values()), apiTotalsByUnit: totalsByUnit(source.values()),
  };
}

function collectSourceRows(pages: readonly SourcePage[]) {
  const rows = new Map<string, ProofSourceRow>();
  let replayed = 0;
  for (const current of pages) {
    for (const row of current.rows) {
      const prior = rows.get(row.externalId);
      if (prior === undefined) rows.set(row.externalId, row);
      else if (JSON.stringify(prior) === JSON.stringify(row)) replayed += 1;
      else throw new Error('CONFLICTING_EXTERNAL_ROW');
    }
  }
  return { rows, replayed };
}

function uniqueBusinessRows(rows: readonly ProofRow[]): Map<string, ProofRow> {
  const byKey = new Map<string, ProofRow>();
  for (const row of rows) {
    const key = JSON.stringify([row.po, row.barcode, row.name]);
    if (byKey.has(key)) throw new Error('AMBIGUOUS_BUSINESS_KEY');
    byKey.set(key, row);
  }
  return byKey;
}

function compareRow(key: string, { excel, api }: { readonly excel: ProofRow; readonly api: ProofRow | undefined }) {
  if (api === undefined) return [{ kind: 'missing_from_api', key }];
  const hasKnownUnit = excel.unit !== null && api.unit !== null;
  const comparable = hasKnownUnit ? ['quantity', 'unit', 'status'] as const : ['quantity', 'status'] as const;
  return [
    ...(hasKnownUnit ? [] : [{ kind: 'unverified_unit', key }]),
    ...comparable.filter((field) => api[field] !== excel[field])
      .map((field) => ({ kind: 'field_mismatch', key, field, excel: excel[field], api: api[field] })),
  ];
}

function totalsByUnit(rows: Iterable<ProofRow>): Record<string, number> {
  const totals = new Map<string, number>();
  for (const { unit, quantity } of rows) {
    if (unit !== null) totals.set(unit, (totals.get(unit) ?? 0) + quantity);
  }
  return Object.fromEntries(totals);
}
