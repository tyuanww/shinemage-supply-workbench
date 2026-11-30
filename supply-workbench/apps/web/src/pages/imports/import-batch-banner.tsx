import { Tag, Typography } from 'antd';
import type { ImportBatchSummary } from '@sw/contracts';
import { IMPORT_ACTIONS, importActionLabel, importStatusLabel, templateIdLabel, type ImportStatus, type TemplateId } from '@sw/domain';
import { formatDateTime } from '../../shared/ui/format.js';
import { fontSize, space, statusColor } from '../../theme/tokens.js';

const importStatusTone = { parsed: 'info', committed: 'success', discarded: 'neutral', failed: 'danger' } satisfies Record<ImportStatus, keyof typeof statusColor>;

export function ImportStatusTag({ status }: { readonly status: ImportStatus }) {
  const tone = statusColor[importStatusTone[status]];
  return <Tag style={{ color: tone.text, background: tone.bg, borderColor: tone.border, marginInlineEnd: 0 }}>{importStatusLabel(status)}</Tag>;
}

export function ImportBatchBanner(props: {
  readonly template: TemplateId;
  readonly createdAt: string;
  readonly committedAt: string | null;
  readonly coverage: 'full_snapshot' | 'partial';
}) {
  const coverageTone = props.coverage === 'partial' ? statusColor.warning : statusColor.info;
  const coverageText = props.template === 'batch-confirmed-arrival-v1' ? '仅更新已填写的确认日' : coverageLabel(props.coverage);
  const committed = props.committedAt === null ? '' : ` · 提交于 ${formatDateTime(props.committedAt) ?? '时间无法识别'}`;
  return (
    <Typography.Paragraph type="secondary" style={{ fontSize: fontSize.meta, marginBlockEnd: space[1] }}>
      {templateIdLabel(props.template)}
      {' · '}
      导入于 {formatDateTime(props.createdAt) ?? '时间无法识别'}
      {committed}
      {' · '}
      <Tag style={{ color: coverageTone.text, background: coverageTone.bg, borderColor: coverageTone.border }}>{coverageText}</Tag>
    </Typography.Paragraph>
  );
}

function coverageLabel(coverage: 'full_snapshot' | 'partial'): string {
  return coverage === 'partial' ? '部分导入，缺失状态未知' : '完整快照';
}

export function BatchResult({ summary }: { readonly summary: ImportBatchSummary }) {
  if (summary.source?.historyOnly === true) {
    return <Typography.Paragraph role="status" style={{ marginBlockEnd: 0 }}>已归档 {summary.stats.rows} 行</Typography.Paragraph>;
  }
  const replayLabel = summary.procurementReplayOf !== undefined
    ? '已复用原批次的发布结果'
    : summary.source?.replayOf === undefined ? null : '已复用原厂报批次';
  const actions = IMPORT_ACTIONS.filter((action) =>
    summary.stats.byAction[action] > 0 && (summary.bomPreview === undefined || action === 'skip'),
  )
    .map((action) => `${importActionLabel(action)} ${summary.stats.byAction[action]} 行`);
  return (
    <Typography.Paragraph role="status" style={{ marginBlockEnd: 0 }}>
      {replayLabel === null ? <>
        <ImportStatusTag status={summary.status} /> · 共 {summary.stats.rows} 行{actions.length === 0 ? '' : ` · ${actions.join(' · ')}`}
      </> : replayLabel}
    </Typography.Paragraph>
  );
}
