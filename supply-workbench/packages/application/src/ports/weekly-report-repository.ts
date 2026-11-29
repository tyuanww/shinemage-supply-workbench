import type { LocalDate, WeeklyReport, WeeklyReportExport } from '@sw/domain';

export type WeeklyReportSummary = Pick<WeeklyReport, 'id' | 'weekStart' | 'generatedAt' | 'generatedBy' | 'supersededBy' | 'exports'> & {
  readonly generatedByName: string | null;
};

export interface WeeklyReportRepository {
  /** 找不到就抛 NotFoundError。 */
  get(id: string): Promise<WeeklyReport>;
  /** 找不到返回 undefined。 */
  find(id: string): Promise<WeeklyReport | undefined>;
  /** 这一周尚未被替代的周报。没有就 undefined。 */
  findCurrent(weekStart: LocalDate): Promise<WeeklyReport | undefined>;
  /** 按生成时间倒序。page 从 1 开始。 */
  list(page: { readonly page: number; readonly pageSize: number }): Promise<{ readonly items: readonly WeeklyReportSummary[]; readonly total: number }>;
  /** 在工作单元内按周锁定，替代当前版本并插入新的冻结版本。 */
  replaceCurrent(entity: WeeklyReport & { readonly supersededBy: null }): Promise<void>;
  appendExport(input: { readonly id: string; readonly entry: WeeklyReportExport; readonly at: string }): Promise<void>;
}
