import { createHash } from 'node:crypto';
import { ProcurementSourcePageSchema, type ProcurementComparisonRow as Row, type ProcurementPeriod as Period, type ProcurementSourcePage as SourcePage, type ProcurementSourceRow as SourceRow, type ProcurementStagedPage as StagedPage } from '../../packages/contracts/src/procurement-api-evidence.js';

type PageContext = { readonly expected: Period; readonly snapshot: string | undefined };

export function checkpoint(records: readonly StagedPage[], expected: Period) {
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

export function parsePage(raw: string, { expected, snapshot }: PageContext): SourcePage {
  const decoded = ProcurementSourcePageSchema.parse(JSON.parse(raw));
  if (decoded.scope !== expected.scope || decoded.from !== expected.from || decoded.through !== expected.through) {
    throw new Error('SCOPE_OR_PERIOD_MISMATCH');
  }
  if (snapshot !== undefined && decoded.snapshot !== snapshot) throw new Error('SNAPSHOT_CHANGED');
  return decoded;
}

export function sha256(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export function compareProcurementRows(excel: readonly Row[], input: {
  readonly staged: readonly StagedPage[]; readonly expected: Period;
}) {
  const { pages, cursor, snapshot } = checkpoint(input.staged, input.expected);
  if (snapshot === undefined || cursor !== null) throw new Error('INCOMPLETE_API_SNAPSHOT');
  const deduplicated = collectSourceRows(pages);
  const source = uniqueBusinessRows([...deduplicated.rows.values()]);
  const reference = uniqueBusinessRows(excel);
  const differences = [
    ...[...reference].flatMap(([key, prior]) => compareRow(key, { excel: prior, api: source.get(key) })),
    ...[...source.keys()].filter((key) => !reference.has(key)).map((key) => ({ kind: 'unexpected_from_api', key })),
  ];
  return {
    aligned: differences.length === 0, snapshot, distinctApiRows: source.size, replayedApiRows: deduplicated.replayed,
    differences, excelTotalsByUnit: totalsByUnit(reference.values()), apiTotalsByUnit: totalsByUnit(source.values()),
  };
}

export function procurementKey({ po, barcode, name }: Row): string {
  return JSON.stringify([po, barcode, name]);
}

function collectSourceRows(pages: readonly SourcePage[]) {
  const rows = new Map<string, SourceRow>();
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

function uniqueBusinessRows(rows: readonly Row[]): Map<string, Row> {
  const byKey = new Map<string, Row>();
  for (const row of rows) {
    const key = procurementKey(row);
    if (byKey.has(key)) throw new Error('AMBIGUOUS_BUSINESS_KEY');
    byKey.set(key, row);
  }
  return byKey;
}

function compareRow(key: string, { excel, api }: { readonly excel: Row; readonly api: Row | undefined }) {
  if (api === undefined) return [{ kind: 'missing_from_api', key }];
  const hasKnownUnit = excel.unit !== null && api.unit !== null;
  const comparable = hasKnownUnit ? ['quantity', 'unit', 'status'] as const : ['quantity', 'status'] as const;
  return [
    ...(hasKnownUnit ? [] : [{ kind: 'unverified_unit', key }]),
    ...comparable.filter((field) => api[field] !== excel[field])
      .map((field) => ({ kind: 'field_mismatch', key, field, excel: excel[field], api: api[field] })),
  ];
}

function totalsByUnit(rows: Iterable<Row>): Record<string, number> {
  const totals = new Map<string, number>();
  for (const { unit, quantity } of rows) {
    if (unit !== null) totals.set(unit, (totals.get(unit) ?? 0) + quantity);
  }
  return Object.fromEntries(totals);
}
