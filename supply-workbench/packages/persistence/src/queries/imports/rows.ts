import { and, eq, inArray, sql } from 'drizzle-orm';
import { IMPORT_ACTIONS, ISSUE_CODES, ISSUE_SEVERITIES, type ImportAction, type ImportIssue } from '@sw/domain';
import type { ImportRowView, ImportRowsQuery } from '../../../../application/src/imports/views.js';
import { importIssueFrom } from '../../mappers/issues.js';
import { importRows } from '../../schema/archive.js';

export function rowFilter(query: ImportRowsQuery) {
  return and(
    eq(importRows.importBatchId, query.importBatchId),
    query.action === undefined ? undefined : eq(importRows.action, query.action),
    query.sheet === undefined ? undefined : eq(importRows.sheetName, query.sheet),
    query.issueCode === undefined ? undefined : hasIssue(query.issueCode),
  );
}

function hasIssue(issueCode: string) {
  if (!ISSUE_CODES.some((code) => code === issueCode)) return sql`false`;
  const parsedIssues = sql`case when jsonb_typeof(${importRows.issues}) = 'array' then ${importRows.issues} else '[]'::jsonb end`;
  return sql`exists (
    select 1 from jsonb_array_elements(${parsedIssues}) as issue(value)
    where issue.value->>'code' = ${issueCode}
      and ${inArray(sql`issue.value->>'severity'`, ISSUE_SEVERITIES)}
      and jsonb_typeof(issue.value->'message') = 'string'
  )`;
}

export function rowView(row: typeof importRows.$inferSelect): ImportRowView {
  return {
    id: row.id,
    importBatchId: row.importBatchId,
    sheetName: row.sheetName,
    rowNo: row.rowNo,
    raw: row.raw,
    parsed: row.parsed,
    issues: issuesOf(row.issues),
    action: actionOf(row.action),
    targetId: row.targetId,
    skipReason: row.skipReason,
  };
}

export function issuesOf(value: unknown): ImportIssue[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap(issueOf);
}

function issueOf(value: unknown): ImportIssue[] {
  const issue = importIssueFrom(value);
  return issue === null ? [] : [issue];
}

function actionOf(value: string): ImportAction {
  for (const action of IMPORT_ACTIONS) if (action === value) return action;
  throw new Error(`认不出的导入动作: ${value}`);
}

