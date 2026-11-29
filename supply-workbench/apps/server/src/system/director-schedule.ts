import { readdir, readFile } from 'node:fs/promises';
import { join, parse } from 'node:path';
import { SCHEDULE_MILESTONES, DirectorProjectSchema, type DirectorProject } from '@sw/contracts';
import type { WorkbookLike, WorkbookReader } from '@sw/application';

type Sheet = WorkbookLike['sheets'][number];
const basic = ['产品名称', '项目对接人', '主要事项', '预计入仓时间'] as const;
const headers: readonly string[] = [...basic, ...SCHEDULE_MILESTONES];
const workbookAliases = new Map([['产品名', '产品名称'], ['中试原料到货时间', '中式原料到货时间']]);
const combinedMilestone = '兼稳结束时间';
const separateMilestones = new Set(['稳定性结束时间', '兼容性结束时间']);

type Header = { readonly row: number; readonly columns: ReadonlyMap<string, number>; readonly hasDuplicate: boolean };

function readHeader(sheet: Sheet, { row, isXlsx }: { readonly row: number; readonly isXlsx: boolean }): Header {
  const columns = new Map<string, number>();
  let hasDuplicate = false;
  for (let col = 1; col <= Math.min(sheet.columnCount, 128); col++) {
    const cell = sheet.cell(row, col);
    if (!cell || cell.mergedFrom !== undefined) continue;
    const label = cell.text.trim();
    const field = isXlsx ? workbookAliases.get(label) ?? label : label;
    if (headers.includes(field) || (isXlsx && field === combinedMilestone)) {
      hasDuplicate ||= columns.has(field);
      columns.set(field, col);
    }
  }
  return { row, columns, hasDuplicate };
}

function hasRequiredFields({ columns }: Header) {
  const hasCombinedMilestone = columns.has(combinedMilestone);
  return headers.every((field) => columns.has(field) || (hasCombinedMilestone && separateMilestones.has(field)));
}

function findHeader(sheet: Sheet, kind: WorkbookLike['source']['kind']): Header {
  const isXlsx = kind === 'xlsx';
  const first = readHeader(sheet, { row: 1, isXlsx });
  const second = isXlsx ? readHeader(sheet, { row: 2, isXlsx }) : undefined;
  if (second && hasRequiredFields(first) && hasRequiredFields(second)) throw new Error('新品排期表头不明确');
  const header = first.columns.size === 0 ? second ?? first : first;
  if (header.hasDuplicate) throw new Error('新品排期字段重复');
  if (!hasRequiredFields(header)) throw new Error('新品排期缺少必要字段');
  return header;
}

function displayedCell(sheet: Sheet, address: { row: number; col: number }) {
  const { row, col } = address;
  const merge = sheet.merges.find((m) => row >= m.r1 && row <= m.r2 && col >= m.c1 && col <= m.c2);
  const cell = sheet.cell(merge?.r1 ?? row, merge?.c1 ?? col);
  if (!cell) return '';
  return (cell.displayText ?? cell.richText ?? cell.text).trim();
}

export function scheduleProjects(book: WorkbookLike, brand: string): DirectorProject[] {
  const sheet = book.source.kind === 'csv' ? book.sheets[0] : book.sheets.find((entry) => entry.name === '开发中产品');
  if (!sheet) throw new Error('找不到开发中产品工作表');
  const header = findHeader(sheet, book.source.kind);
  const projects: DirectorProject[] = [];
  for (let row = header.row + 1; row <= sheet.rowCount; row++) {
    const value = (field: string) => {
      const col = header.columns.get(field);
      return col === undefined ? '' : displayedCell(sheet, { row, col });
    };
    const name = value('产品名称');
    if (!name) continue;
    const milestones = Object.fromEntries(SCHEDULE_MILESTONES.map((key) => [key, value(key)]));
    projects.push(DirectorProjectSchema.parse({ row, brand, name, contact: value('项目对接人'), notes: value('主要事项'), arrival: value('预计入仓时间'), milestones }));
  }
  return projects;
}

export async function directorSchedule(directory: string | undefined, reader: WorkbookReader) {
  if (!directory) return { brands: [], projects: [] };
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.filter((entry) => entry.isFile() && !entry.name.startsWith('~$') && /\.(xlsx|csv)$/iu.test(entry.name));
  const brands = files.map((entry) => parse(entry.name).name.trim());
  if (new Set(brands).size !== files.length || brands.includes('')) throw new Error('新品排期品牌文件重复或未命名');
  const projects: DirectorProject[] = [];
  for (const file of files) {
    const bytes = await readFile(join(directory, file.name));
    const book = await reader.read(bytes, file.name);
    projects.push(...scheduleProjects(book, parse(file.name).name.trim()));
  }
  return { brands, projects };
}
