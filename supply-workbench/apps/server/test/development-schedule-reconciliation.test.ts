import { hash } from 'node:crypto';
import { createRequire } from 'node:module';
import { EntityIdSchema, SCHEDULE_MILESTONES, type ProductDevelopment, type ProductDevelopmentProject } from '@sw/contracts';
import { localDate } from '@sw/domain';
import { readXlsx } from '@sw/importers';
import { expect, it } from 'vitest';
import { reconcileDevelopmentSchedule } from '../../../scripts/reconcile-development-schedule.js';
import { scheduleProjects } from '../src/system/director-schedule.js';

const xlsx = createRequire(new URL('../../../packages/importers/package.json', import.meta.url))('xlsx');
const brand = '合成品牌';
const businessDate = localDate('2026-11-30');
const worksheet = '开发中产品';

function fixture({ milestone = '', unnamedRow = false } = {}) {
  const book = xlsx.utils.book_new();
  const headers = ['产品名称', '项目对接人', '主要事项', '预计入仓时间', ...SCHEDULE_MILESTONES];
  const rows = [headers, ['合成面霜', '联系人甲', '确认配方', '2026/12/8', milestone], ['合成乳液', '联系人乙', '等待包材', '2027.01']];
  if (unnamedRow) rows.push(['', '联系人丙', '待核验']);
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), worksheet);
  const bytes = Buffer.from(xlsx.write(book, { type: 'buffer', bookType: 'xlsx' }));
  const scope = { brand, store: 'dafuyan' as const, workbookSha256: hash('sha256', bytes, 'hex'), businessDate };
  const workbook = { bytes, fileName: '合成品牌.xlsx' };
  const homepageSnapshot = scheduleProjects(readXlsx(workbook), scope.brand);
  const projects: ProductDevelopmentProject[] = homepageSnapshot.map(({ row, name, contact, notes, arrival }) => ({
    id: EntityIdSchema.parse('0199f0a0-0000-7000-8000-00000000000' + row), store: scope.store, title: name,
    productLeadUserId: EntityIdSchema.parse('0199f0a0-0000-7000-8000-000000000002'), productLeadName: null,
    createdBy: EntityIdSchema.parse('0199f0a0-0000-7000-8000-000000000001'), createdAt: '2026-11-30T00:00:00.000Z',
    canManage: true, nodes: [],
    progress: {
      confirmedStage: 'development', contacts: contact, currentNote: notes,
      forecast: { raw: arrival, ...(row === 2 ? { date: localDate('2026-12-08') } : {}) },
      source: { fileName: '同一原件改名.xlsx', fileId: scope.workbookSha256, sheet: worksheet, row,
        cells: [{ address: 'A' + row, label: '产品名称', raw: name }] },
    },
  }));
  const snapshot: ProductDevelopment = { businessDate, canCreateProject: true, users: [], projects };
  return { scope, workbook, homepageSnapshot, snapshot };
}

it('同一原件逐行核对，保留完整日期与月份文本的区别', () => {
  expect(reconcileDevelopmentSchedule(fixture())).toMatchObject({ homepageRows: 2, matchedRows: 2, issues: [] });
});

it('同数量时仍列出漏项、重复关联、错误店铺和旧原件', () => {
  const input = fixture();
  const [first, second] = input.snapshot.projects;
  if (!first || !second) throw new Error('缺少合成项目');
  const duplicate = { ...first, id: second.id };
  const compare = (projects: ProductDevelopmentProject[]) => reconcileDevelopmentSchedule({ ...input, snapshot: { ...input.snapshot, projects } });
  expect(compare([first, duplicate]).issues).toEqual([
    { kind: 'duplicate_project_source', row: 2, projectIds: [first.id, second.id] },
    { kind: 'missing_project', row: 3 },
  ]);
  expect(compare([first, { ...second, store: 'yiling' }]).issues).toEqual([{ kind: 'missing_project', row: 3 }]);
  expect(compare([first, { ...second, progress: { confirmedStage: 'development' } }]).issues).toEqual([
    { kind: 'unverified_project_source', projectId: second.id },
    { kind: 'missing_project', row: 3 },
  ]);
});

it('保留首页展示差异、无标题原行和未对照的里程碑', () => {
  const input = fixture({ milestone: '2026/12/4', unnamedRow: true });
  const homepageSnapshot = input.homepageSnapshot.map(row => row.row === 2 ? { ...row, arrival: '2026/12/9' } : row);
  expect(reconcileDevelopmentSchedule({ ...input, homepageSnapshot }).issues).toEqual([
    { kind: 'unidentified_workbook_row', row: 4 },
    { kind: 'homepage_row_differs', row: 2 },
    { kind: 'homepage_milestones_need_mapping', row: 2, milestones: ['配方确认时间'] },
  ]);
});

it('结构化字段变化以及将月份文本补成具体日均列为差异', () => {
  const input = fixture();
  const projects = input.snapshot.projects.map(project => project.progress?.source?.row === 3
    ? { ...project, progress: { ...project.progress, contacts: '另一联系人', forecast: { raw: '2027.01', date: localDate('2027-01-01') } } }
    : project);
  expect(reconcileDevelopmentSchedule({ ...input, snapshot: { ...input.snapshot, projects } }).issues).toEqual([
    { kind: 'fields_differ', row: 3, projectId: projects[1]?.id, fields: ['contacts', 'forecast'] },
  ]);
});

it('规范日期相同但进度页显示了不同的交期时仍列为差异', () => {
  const input = fixture();
  const projects = input.snapshot.projects.map(project => project.progress?.source?.row === 2
    ? { ...project, progress: { ...project.progress, forecast: { raw: '2027/12/28', date: localDate('2026-12-08') } } }
    : project);
  expect(reconcileDevelopmentSchedule({ ...input, snapshot: { ...input.snapshot, projects } }).issues).toEqual([
    { kind: 'fields_differ', row: 2, projectId: projects[0]?.id, fields: ['forecast'] },
  ]);
});

it('拒绝越过签收业务日或原件摘要比对', () => {
  const input = fixture();
  expect(() => reconcileDevelopmentSchedule({ ...input, scope: { ...input.scope, workbookSha256: '0'.repeat(64) } })).toThrow('工作簿摘要');
  expect(() => reconcileDevelopmentSchedule({ ...input, snapshot: { ...input.snapshot, businessDate: localDate('2026-12-01') } })).toThrow('业务日');
});
