import type { BuyerInput } from '../../features/performance/index.js';
import { MetricStrip } from '../../shared/ui/metric-strip.js';

export function BuyerLoadSummary({ inputs }: { readonly inputs: readonly BuyerInput[] }) {
  const open = inputs.reduce((sum, row) => sum + row.openBatches, 0);
  const overdue = inputs.reduce((sum, row) => sum + row.overdue, 0);
  const missing = inputs.reduce((sum, row) => sum + row.missingDate, 0);
  return <MetricStrip
    ariaLabel="已归属采购批次汇总"
    compact
    items={[
      { key: 'open', label: '已归属开放', value: open, unit: '批' },
      { key: 'overdue', label: '已归属逾期', value: overdue, unit: '批', tone: 'danger' },
      { key: 'missing', label: '已归属缺确认日期', value: missing, unit: '批', tone: 'warning' },
    ]} />;
}
