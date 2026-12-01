import type { ProcurementStore } from '@sw/domain';
import type { BatchView, LinesQuery, LineSummary, OrderLineDetail, OrderLineList } from '../follow-up/views.js';

export interface LineQueries {
  /** 按 05 第 4.3 节筛选。找不到的筛选条件返回空列表，不把缺失写成 0。 */
  list(query: LinesQuery): Promise<OrderLineList>;
  /** 与列表相同筛选条件下的聚合计数，供页面头部指标和图表使用。 */
  summary(query: LinesQuery): Promise<LineSummary>;
  /** 找不到就抛 NotFoundError。 */
  getDetail(lineId: string, store?: ProcurementStore): Promise<OrderLineDetail>;
  /** 找不到就抛 NotFoundError。 */
  getBatch(batchId: string): Promise<BatchView>;
}
