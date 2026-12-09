import { FIRST_ROUND_EXCEL_TEMPLATES, type FirstRoundExcelTemplate } from '@sw/domain';
import { writeUrlState } from '../../../shared/hooks/url-state.js';

export type ImportDataSource = FirstRoundExcelTemplate | 'overview';

export function importDataSourceOf(value: string | null): ImportDataSource | null {
  if (value === 'overview') return value;
  return FIRST_ROUND_EXCEL_TEMPLATES.find((template) => template === value) ?? null;
}

export function importDataSourcesSearch(search: string, source: ImportDataSource | null): string {
  return writeUrlState(search, { view: 'history', dataSource: source });
}
