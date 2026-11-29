import { createRequire } from 'node:module';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SCHEDULE_MILESTONES } from '@sw/contracts';
import { readCsv, readXlsx, workbookReader } from '@sw/importers';
import { directorSchedule, scheduleProjects } from '../src/system/director-schedule.js';

const xlsx = createRequire(new URL('../../../packages/importers/package.json', import.meta.url))('xlsx');
const headers = ['产品名称', '项目对接人', '主要事项', '预计入仓时间', ...SCHEDULE_MILESTONES];

function workbookBytes(rows: readonly (readonly string[])[]) {
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([headers, ['已下单的合成产品']]), '已下单产品');
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), '开发中产品');
  return Buffer.from(xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' }));
}

describe('新品排期显示值', () => {
  it('保留电子表格导出的富文本事项', () => {
    const book = readCsv(Buffer.from(headers.join(',') + '\n合成乳液,甲'), '合成品牌.csv');
    const [sheet] = book.sheets;
    if (!sheet) throw new Error('缺少合成工作表');
    const formatted = { ...sheet, cell: (row: number, col: number) => row === 2 && col === 3
      ? { kind: 'string' as const, value: '', text: '', richText: '打样完成\n复核包装' } : sheet.cell(row, col) };
    expect(scheduleProjects({ ...book, sheets: [formatted] }, '合成品牌')[0]?.notes).toBe('打样完成\n复核包装');
  });

  it('保留飞书的月份精度、文字交期和合并事项，只计有产品名的行', () => {
    const book = xlsx.utils.book_new();
    const sheet = xlsx.utils.aoa_to_sheet([headers, ['合成面膜', '甲', '复核样品', 2027.01],
      ['合成乳液', '', '', 46445], ['合成喷雾', '乙', '', '下单后两个月'], [' ', '乙']]);
    sheet.D3.z = 'yyyy/m/d';
    sheet['!merges'] = [xlsx.utils.decode_range('C2:C3')];
    xlsx.utils.book_append_sheet(book, sheet, '开发中产品');
    const parsed = readXlsx({ bytes: xlsx.write(book, { type: 'buffer', bookType: 'xlsx' }), fileName: '合成品牌.xlsx' });
    const rows = scheduleProjects(parsed, '合成品牌');
    expect(rows.map((row) => row.arrival)).toEqual(['2027.01', '2027/2/27', '下单后两个月']);
    expect(rows[1]).toMatchObject({ contact: '', notes: '复核样品', row: 3 });
  });

  it('读取第二行表头和已验证的列名，保留开发中产品的原表行号', async () => {
    const bytes = workbookBytes([
      ['合成品牌新品排期'],
      ['产品名', '项目对接人', '主要事项', '预计入仓时间', '配方确认时间', '兼稳结束时间', '设计方案确认时间',
        '中试原料到货时间', '中试时间', '功效测试结束时间', '备案提交时间', '备案下证时间', 'BOM表搭建情况',
        '大货稿件情况', '成本核算情况', '通知下单时间'],
      ['合成乳液', '甲', '复核包装', '2027.01', '', '2026/12/20', '', '2026/12/21'],
      ['', '乙', '缺少产品名'],
      ['合成面霜', '丙'],
    ]);
    const directory = await mkdtemp(join(tmpdir(), 'sw-director-schedule-'));
    try {
      await writeFile(join(directory, '合成品牌.xlsx'), bytes);
      const result = await directorSchedule(directory, workbookReader({ engine: 'sheetjs' }));
      expect(result.brands).toEqual(['合成品牌']);
      expect(result.projects).toMatchObject([
        { row: 3, brand: '合成品牌', name: '合成乳液', contact: '甲', notes: '复核包装', arrival: '2027.01',
          milestones: { 中式原料到货时间: '2026/12/21', 稳定性结束时间: '', 兼容性结束时间: '' } },
        { row: 5, brand: '合成品牌', name: '合成面霜', contact: '丙' },
      ]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    { rows: [['合成品牌新品排期'], [...headers, '产品名']], error: '新品排期字段重复' },
    { rows: [['合成品牌新品排期'], [...headers, '中试原料到货时间']], error: '新品排期字段重复' },
    { rows: [headers, headers], error: '新品排期表头不明确' },
    { rows: [['产品名', '主要事项'], headers], error: '新品排期缺少必要字段' },
    { rows: [['合成品牌新品排期'], headers.filter((field) => field !== '预计入仓时间')], error: '新品排期缺少必要字段' },
    { rows: [['合成品牌新品排期'], headers.filter((field) => field !== '稳定性结束时间')], error: '新品排期缺少必要字段' },
    { rows: [['合成品牌新品排期'], [], headers], error: '新品排期缺少必要字段' },
  ])('拒绝异常表头：$error', ({ rows, error }) => {
    const parsed = readXlsx({ bytes: workbookBytes(rows), fileName: '合成品牌.xlsx' });
    expect(() => scheduleProjects(parsed, '合成品牌')).toThrow(error);
  });
});
