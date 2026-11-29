import { hash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { scheduleProjects } from '../apps/server/src/system/director-schedule.js';
import { DirectorScheduleSchema, SCHEDULE_MILESTONES, type DirectorProject } from '../packages/contracts/src/director-projects.js';
import {
  ProductDevelopmentSchema, ProductDevelopmentStoreSchema, type ProductDevelopment, type ProductDevelopmentProject,
} from '../packages/contracts/src/product-development.js';
import type { DevelopmentWorkbookCandidate } from '../packages/contracts/src/development-workbook.js';
import { LocalDateSchema } from '../packages/contracts/src/values.js';
import { previewDevelopmentWorkbook } from '../packages/importers/src/templates/development-workbook-preview/index.js';
import { readXlsx } from '../packages/importers/src/workbook/index.js';

const worksheet = '开发中产品';
type Scope = {
  readonly brand: string;
  readonly store: ProductDevelopmentProject['store'];
  readonly businessDate: ProductDevelopment['businessDate'];
  readonly workbookSha256: string;
};
type Field = 'title' | 'stage' | 'contacts' | 'currentNote' | 'forecast';
type Issue =
  | { readonly kind: 'empty_workbook' }
  | { readonly kind: 'missing_project' | 'unidentified_workbook_row' | 'missing_preview_row'
      | 'homepage_row_missing' | 'homepage_row_unexpected' | 'homepage_row_differs'; readonly row: number }
  | { readonly kind: 'homepage_milestones_need_mapping'; readonly row: number; readonly milestones: ReadonlyArray<typeof SCHEDULE_MILESTONES[number]> }
  | { readonly kind: 'unverified_project_source' | 'unexpected_project_row'; readonly projectId: string }
  | { readonly kind: 'duplicate_project_source'; readonly row: number; readonly projectIds: readonly string[] }
  | { readonly kind: 'workbook_conflict'; readonly row: number; readonly conflicts: ReadonlyArray<DevelopmentWorkbookCandidate['conflicts'][number]['kind']> }
  | { readonly kind: 'fields_differ'; readonly row: number; readonly projectId: string; readonly fields: readonly Field[] };

export function reconcileDevelopmentSchedule(input: {
  readonly scope: Scope;
  readonly workbook: { readonly fileName: string; readonly bytes: Uint8Array };
  readonly homepageSnapshot: readonly DirectorProject[];
  readonly snapshot: ProductDevelopment;
}) {
  const { scope, workbook, snapshot } = input;
  if (scope.workbookSha256 !== hash('sha256', workbook.bytes, 'hex')) throw new Error('工作簿摘要与已登记原件不一致');
  if (scope.businessDate !== snapshot.businessDate) throw new Error('结构化快照业务日与对账范围不一致');
  const preview = previewDevelopmentWorkbook({ ...workbook, store: scope.store });
  const workbookProjects = scheduleProjects(readXlsx(workbook), scope.brand);
  const homepageRows = new Set(workbookProjects.map(({ row }) => row));
  const candidates = new Map(preview.candidates.filter(({ source }) => source.sheet === worksheet).map(item => [item.source.row, item]));
  const issues: Issue[] = preview.unidentifiedRows.filter(({ source }) => source.sheet === worksheet)
    .map(({ source }) => ({ kind: 'unidentified_workbook_row', row: source.row }));
  if (workbookProjects.length === 0) issues.push({ kind: 'empty_workbook' });
  const capturedHomepage = input.homepageSnapshot.filter(({ brand }) => brand === scope.brand);
  const remainingHomepage = homepageByRow(capturedHomepage);
  const index = indexProjects({ scope, snapshot, homepageRows, issues });
  let matchedRows = 0;
  for (const row of workbookProjects) {
    const rowIssues = reconcileRow({ row, homepage: remainingHomepage.get(row.row) ?? [],
      candidate: candidates.get(row.row), projects: index.get(row.row) ?? [] });
    remainingHomepage.delete(row.row);
    if (rowIssues.length === 0) matchedRows++;
    issues.push(...rowIssues);
  }
  for (const row of remainingHomepage.keys()) issues.push({ kind: 'homepage_row_unexpected', row });
  return { scope, worksheet, workbookRows: workbookProjects.length, homepageRows: capturedHomepage.length, matchedRows, issues };
}

function reconcileRow({ row, homepage, candidate, projects }: {
  readonly row: DirectorProject;
  readonly homepage: readonly DirectorProject[];
  readonly candidate: DevelopmentWorkbookCandidate | undefined;
  readonly projects: readonly ProductDevelopmentProject[];
}): Issue[] {
  const issues: Issue[] = [];
  checkHomepageRow({ source: row, snapshot: homepage }, issues);
  if (candidate === undefined) issues.push({ kind: 'missing_preview_row', row: row.row });
  else if (candidate.conflicts.length > 0) {
    issues.push({ kind: 'workbook_conflict', row: row.row, conflicts: [...new Set(candidate.conflicts.map(({ kind }) => kind))] });
  }
  const [project, duplicate] = projects;
  if (project === undefined) issues.push({ kind: 'missing_project', row: row.row });
  else if (duplicate !== undefined) issues.push({ kind: 'duplicate_project_source', row: row.row, projectIds: projects.map(({ id }) => id).sort() });
  else {
    const fields = differingFields({ row, candidate, project });
    if (fields.length > 0) issues.push({ kind: 'fields_differ', row: row.row, projectId: project.id, fields });
  }
  return issues;
}

function homepageByRow(projects: readonly DirectorProject[]): Map<number, DirectorProject[]> {
  const byRow = new Map<number, DirectorProject[]>();
  for (const project of projects) {
    const rows = byRow.get(project.row) ?? [];
    rows.push(project);
    byRow.set(project.row, rows);
  }
  return byRow;
}

function checkHomepageRow({ source, snapshot }: { readonly source: DirectorProject; readonly snapshot: readonly DirectorProject[] }, issues: Issue[]): void {
  const [row, duplicate] = snapshot;
  if (row === undefined) {
    issues.push({ kind: 'homepage_row_missing', row: source.row });
    return;
  }
  if (duplicate !== undefined || source.name !== row.name || source.contact !== row.contact || source.notes !== row.notes ||
      source.arrival !== row.arrival || SCHEDULE_MILESTONES.some(key => source.milestones[key] !== row.milestones[key])) {
    issues.push({ kind: 'homepage_row_differs', row: source.row });
  }
  const milestones = SCHEDULE_MILESTONES.filter(key => row.milestones[key] !== '');
  if (milestones.length > 0) issues.push({ kind: 'homepage_milestones_need_mapping', row: source.row, milestones });
}

function indexProjects(input: {
  readonly scope: Scope;
  readonly snapshot: ProductDevelopment;
  readonly homepageRows: ReadonlySet<number>;
  readonly issues: Issue[];
}): Map<number, ProductDevelopmentProject[]> {
  const { scope, snapshot, homepageRows, issues } = input;
  const index = new Map<number, ProductDevelopmentProject[]>();
  for (const project of snapshot.projects.filter(({ store }) => store === scope.store)) {
    const source = project.progress?.source;
    if (source?.fileId !== scope.workbookSha256 || source.sheet !== worksheet) {
      if (mayAppearOnHomepage(project)) issues.push({ kind: 'unverified_project_source', projectId: project.id });
    } else if (!homepageRows.has(source.row)) {
      issues.push({ kind: 'unexpected_project_row', projectId: project.id });
    } else {
      const projects = index.get(source.row) ?? [];
      projects.push(project);
      index.set(source.row, projects);
    }
  }
  return index;
}

function mayAppearOnHomepage(project: ProductDevelopmentProject): boolean {
  const stage = project.progress?.confirmedStage;
  return stage !== 'ordered' && stage !== 'received';
}

function differingFields({ row, candidate, project }: {
  readonly row: DirectorProject;
  readonly candidate: DevelopmentWorkbookCandidate | undefined;
  readonly project: ProductDevelopmentProject;
}): Field[] {
  const current = project.progress;
  const comparisons: Record<Field, boolean> = {
    title: project.title === row.name,
    stage: current?.confirmedStage === 'development',
    contacts: (current?.contacts?.trim() ?? '') === row.contact,
    currentNote: (current?.currentNote?.trim() ?? '') === row.notes,
    forecast: sameForecast({ row, candidate, current }),
  };
  const fields: readonly Field[] = ['title', 'stage', 'contacts', 'currentNote', 'forecast'];
  return fields.filter(field => !comparisons[field]);
}

function sameForecast({ row, candidate, current }: {
  readonly row: DirectorProject;
  readonly candidate: DevelopmentWorkbookCandidate | undefined;
  readonly current: ProductDevelopmentProject['progress'];
}): boolean {
  const sourceDate = candidate?.forecast;
  const { date, raw = '' } = current?.forecast ?? {};
  if (raw.trim() !== row.arrival) return false;
  if (sourceDate?.date !== undefined) {
    return sourceDate.displayText.trim() === row.arrival && sourceDate.date === date;
  }
  return date === undefined;
}

async function main(args: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...args], allowPositionals: true,
    options: { brand: { type: 'string' }, store: { type: 'string' }, 'business-date': { type: 'string' }, sha256: { type: 'string' } },
  });
  const [workbookPath = '', homepagePath = '', snapshotPath = ''] = positionals;
  if (positionals.length !== 3) throw new Error('输入工作簿路径、首页快照路径和结构化快照路径');
  const scope = readScope(values);
  const [bytes, homepageData, data] = await Promise.all([readFile(workbookPath), readFile(homepagePath, 'utf8'), readFile(snapshotPath, 'utf8')]);
  const homepage = DirectorScheduleSchema.safeParse(JSON.parse(homepageData));
  if (!homepage.success) throw new Error('首页快照不符合总监排期接口格式');
  if (!homepage.data.brands.includes(scope.brand)) throw new Error('首页快照未纳入已登记品牌');
  const snapshot = ProductDevelopmentSchema.safeParse(JSON.parse(data));
  if (!snapshot.success) throw new Error('结构化快照不符合新品接口格式');
  const report = reconcileDevelopmentSchedule({ scope, homepageSnapshot: homepage.data.projects, snapshot: snapshot.data,
    workbook: { fileName: basename(workbookPath), bytes } });
  console.log(JSON.stringify(report, null, 2));
  if (report.issues.length > 0) process.exitCode = 2;
}

function readScope(values: Readonly<Record<string, string | undefined>>): Scope {
  const brand = values.brand?.trim();
  const workbookSha256 = values.sha256;
  if (!brand || workbookSha256 === undefined || !/^[a-f0-9]{64}$/u.test(workbookSha256)) {
    throw new Error('输入已登记的 --brand 和 --sha256');
  }
  return { brand, workbookSha256, store: ProductDevelopmentStoreSchema.parse(values.store),
    businessDate: LocalDateSchema.parse(values['business-date']) };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : '新品来源对账失败');
    process.exitCode = 1;
  });
}
