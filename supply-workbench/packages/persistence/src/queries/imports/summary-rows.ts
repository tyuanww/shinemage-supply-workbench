import { and, asc, eq, sql } from 'drizzle-orm';
import { IMPORT_ACTIONS, ISSUE_CATALOG, ISSUE_CODES, normalizeText, type ImportAction, type IssueCode, type IssueSeverity } from '@sw/domain';
import type { ImportBatchSummary } from '../../../../application/src/imports/views.js';
import type { AppDatabase } from '../../client.js';
import { importIssueFrom, toIssueRecord } from '../../mappers/issues.js';
import { importRows } from '../../schema/archive.js';

const PAGE_SIZE = 1024;
const SAMPLE_LIMIT = 5;

export type RowSummary = Pick<ImportBatchSummary['stats'], 'rows' | 'byAction' | 'byIssue'> & Pick<ImportBatchSummary, 'issueGroups'> & {
  readonly supplierNormNames: readonly string[];
  readonly codeNorms: readonly string[];
};

type IssueGroup = ImportBatchSummary['issueGroups'][number];
type IssueBuckets = Map<IssueCode, { count: number; samples: IssueGroup['samples'][number][] }>;
type RowCursor = Pick<typeof importRows.$inferSelect, 'rowNo' | 'id'>;
type IssueRow = Pick<typeof importRows.$inferSelect, 'issues' | 'rowNo' | 'sheetName'>;

const { id, rowNo, sheetName, action, issues, parsed } = importRows;
const summaryColumns = {
  id, rowNo, sheetName, action, issues,
  supplierRaw: cellText('supplierRaw'),
  itemCodeRaw: cellText('itemCodeRaw'),
  barcodeRaw: cellText('barcodeRaw'),
};

export async function readRowSummary(db: Pick<AppDatabase, 'select'>, batchId: string): Promise<RowSummary> {
  let rows = 0;
  let after: RowCursor | undefined;
  const byAction: Record<ImportAction, number> = { create: 0, update: 0, unchanged: 0, conflict: 0, skip: 0 };
  const groups: IssueBuckets = new Map();
  const supplierNormNames = new Set<string>();
  const codeNorms = new Set<string>();

  for (;;) {
    const page = await db.select(summaryColumns).from(importRows)
      .where(and(eq(importRows.importBatchId, batchId), after === undefined ? undefined : sql`(${rowNo}, ${id}) > (${after.rowNo}, ${after.id})`))
      .orderBy(asc(rowNo), asc(id)).limit(PAGE_SIZE);
    rows += page.length;
    for (const row of page) {
      if (isAction(row.action)) byAction[row.action] += 1;
      collectIssues(groups, row);
      collectText(supplierNormNames, row.supplierRaw);
      collectText(codeNorms, row.itemCodeRaw);
      collectText(codeNorms, row.barcodeRaw);
    }
    const last = page[PAGE_SIZE - 1];
    if (last === undefined) break;
    after = { rowNo: last.rowNo, id: last.id };
  }

  return {
    rows, byAction,
    byIssue: toIssueRecord(Object.fromEntries(ISSUE_CODES.map((code) => {
      const group = groups.get(code);
      return [code, group === undefined ? 0 : group.count];
    }))),
    issueGroups: [...groups].map(([code, { count, samples }]) => ({
      code, severity: severityOf(code), count, samples,
      availableDecisions: code === 'DATE_NO_YEAR' ? ['fill_file_year', 'keep_null'] : [],
    })),
    supplierNormNames: [...supplierNormNames], codeNorms: [...codeNorms],
  };
}

function cellText(key: string) {
  const cell = sql`${parsed} -> ${key}::text`;
  return sql<string | null>`case when jsonb_typeof(${cell} -> 'value') = 'string' then ${cell} ->> 'value' end`;
}

function collectText(values: Set<string>, raw: string | null) {
  if (raw !== null && raw !== '') values.add(normalizeText(raw));
}

function collectIssues(groups: IssueBuckets, row: IssueRow) {
  if (!Array.isArray(row.issues)) return;
  for (const value of row.issues) {
    const issue = importIssueFrom(value);
    if (issue === null) continue;
    let group = groups.get(issue.code);
    if (group === undefined) {
      group = { count: 0, samples: [] };
      groups.set(issue.code, group);
    }
    group.count += 1;
    if (group.samples.length < SAMPLE_LIMIT) {
      group.samples.push({ sheet: row.sheetName, rowNo: row.rowNo, column: issue.column, raw: issue.raw });
    }
  }
}

function severityOf(code: IssueCode): IssueSeverity {
  for (const item of ISSUE_CATALOG) if (item.code === code) return item.severity;
  throw new Error(`问题码没有级别: ${code}`);
}

function isAction(value: string): value is ImportAction {
  return IMPORT_ACTIONS.some((action) => action === value);
}
