import { Flex, Typography } from 'antd';
import type { ImportBatchSummary } from '@sw/contracts';
import { space } from '../../theme/tokens.js';

type Outcome = { readonly applied: string; readonly notWritten: string; readonly pending: string };

export function ImportReceiptOutcomes({ summary, isReplay }: { readonly summary: ImportBatchSummary; readonly isReplay: boolean }) {
  const { applied, notWritten, pending } = outcomes(summary, isReplay);
  return (
    <Flex component="dl" wrap gap={space[3]} className="import-receipt-outcomes" aria-label="本批导入结果" style={{ margin: 0, alignSelf: 'stretch' }}>
      <OutcomeItem label="已生效" value={applied} />
      <OutcomeItem label="未写入" value={notWritten} />
      <OutcomeItem label="待关联" value={pending} />
    </Flex>
  );
}

function OutcomeItem({ label, value }: { readonly label: string; readonly value: string }) {
  return <div>
    <dt><Typography.Text type="secondary">{label}</Typography.Text></dt>
    <dd style={{ margin: 0 }}><Typography.Text strong>{value}</Typography.Text></dd>
  </div>;
}

function outcomes(summary: ImportBatchSummary, isReplay: boolean): Outcome {
  const counts = summary.stats.byAction;
  if (isReplay) return { applied: '本次 0 条', notWritten: '重传，沿用原批次', pending: '查看原批次' };
  if (summary.source?.historyOnly === true) return { applied: '当前 0 条', notWritten: '已归档为历史厂报', pending: '不进入待处理' };
  if (summary.template === 'factory-progress-v1') return factoryOutcomes(summary, summary.factoryReceipt);
  if (summary.template === 'planner-sheet-v1') return { applied: '0 条业务记录', notWritten: '仅保留导入记录', pending: '不需要关联' };

  const skipped = counts.skip + counts.unchanged;
  const pending = summary.template === 'po-master-v1'
    ? summary.pendingProcurementAliases === undefined ? '见本批审核' : `${summary.pendingProcurementAliases} 个供应商别名`
    : '不需要关联';
  return {
    applied: summary.bomPreview?.groups.some(({ parts }) => parts.some(({ kind }) => kind === 'removed')) === true
      ? 'BOM 已更新，含移除子件'
      : `${counts.create + counts.update} 行新增或更新`,
    notWritten: `${skipped} 行未变化或跳过`,
    pending,
  };
}

function factoryOutcomes(summary: ImportBatchSummary, receipt: ImportBatchSummary['factoryReceipt']): Outcome {
  if (receipt === undefined) return { applied: '此批没有写入统计', notWritten: '见导入明细', pending: '见本批待处理' };
  const { publishedRows, pendingRows } = receipt;
  const isReplaced = summary.source?.supersededAt != null;
  return {
    applied: isReplaced ? `已替代，曾写入 ${publishedRows} 条` : `${publishedRows} 条厂报记录`,
    notWritten: `${Math.max(0, summary.stats.rows - publishedRows)} 条未进入业务表`,
    pending: isReplaced ? '该批次已替代' : `${pendingRows} 条待核对订单`,
  };
}
