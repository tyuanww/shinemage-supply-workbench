import { Flex } from 'antd';
import { ProcurementStoreSchema, type ImportBatchSummary } from '@sw/contracts';
import { importStatusLabel, templateIdLabel } from '@sw/domain';
import { BATCH_IMPORT_SOURCE, PROCUREMENT_BATCH_IMPORT_SOURCE } from '../../features/imports/index.js';
import { surfaceStyle } from '../../shared/ui/page.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';
import { ImportSourceButton, ImportSourceDrawer } from './ImportSourceDrawer.js';
import { commitSummary, ImportCommitPanel, type CommitRequest } from './import-commit-panel.js';
import { ImportReceiptOutcomes } from './import-receipt-outcomes.js';
import { useImportSource } from './import-source.js';

export function ImportBatchReceipt({ summary, request, canReviewAliases, isReplay }: {
  readonly summary: ImportBatchSummary;
  readonly request: CommitRequest;
  readonly canReviewAliases: boolean;
  readonly isReplay: boolean;
}) {
  const hasOrderSource = summary.status === 'committed' && ['po-master-v1', 'factory-progress-v1'].includes(summary.template);
  return <SectionGroup title="提交结果">
    <Flex vertical align="start" gap={space[1]} style={{ ...surfaceStyle(), padding: space[3] }}>
      <ImportReceiptOutcomes summary={summary} isReplay={isReplay} />
      {isReplay || summary.source?.historyOnly === true ? null : <ImportCommitPanel summary={commitSummary(summary, canReviewAliases)} request={request} />}
      {hasOrderSource ? <CommittedImportSource summary={summary} /> : null}
    </Flex>
  </SectionGroup>;
}

function CommittedImportSource({ summary }: { readonly summary: ImportBatchSummary }) {
  const source = useImportSource();
  const isFactory = summary.template === 'factory-progress-v1';
  const batchSource = isFactory ? BATCH_IMPORT_SOURCE : PROCUREMENT_BATCH_IMPORT_SOURCE;
  const recordKey = source.sourceKey;
  const isBatch = recordKey === batchSource || (!isFactory && recordKey === BATCH_IMPORT_SOURCE);
  const store = isFactory ? ProcurementStoreSchema.safeParse(source.params.get('store')).data : undefined;
  return <>
    <ImportSourceButton source={source} recordKey={batchSource} />
    <ImportSourceDrawer source={source} fileName={summary.file.originalName} record={isBatch ? {
      key: recordKey,
      items: [
        { key: 'status', label: '导入状态', children: importStatusLabel(summary.status) },
        { key: 'id', label: '导入批次 ID', children: summary.id },
        { key: 'template', label: '导入模板', children: templateIdLabel(summary.template) },
        ...(summary.factoryParty === null ? [] : [{ key: 'factory', label: '代工厂', children: summary.factoryParty.displayName }]),
      ],
      result: summary.source?.historyOnly === true
        ? { kind: 'local', text: '此批为历史厂报，保留原始行和批次回执。' }
        : { kind: 'scope', importId: summary.id, ...(store === undefined ? {} : { store }) },
    } : null} />
  </>;
}
