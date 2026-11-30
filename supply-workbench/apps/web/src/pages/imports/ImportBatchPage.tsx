import { useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { Alert, Button, Descriptions, Flex, Typography } from 'antd';
import { ImportBatchSummarySchema, ProcurementStoreSchema, type ImportBatchSummary } from '@sw/contracts';
import { importStatusLabel, templateIdLabel, type FactoryReportRevision } from '@sw/domain';
import { apiErrorMessage, apiSend } from '../../shared/api/client.js';
import { useCanWrite } from '../../shared/actor.js';
import { detailReturnState } from '../../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { BATCH_IMPORT_SOURCE, decisionsWithDateDecision, issueGroupText, PROCUREMENT_BATCH_IMPORT_SOURCE } from '../../features/imports/index.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';
import { BatchResult, ImportBatchBanner } from './import-batch-banner.js';
import { ImportConflictPortal } from './ImportConflictPortal.js';
import { commitSummary, ImportCommitPanel, type CommitRequest } from './import-commit-panel.js';
import { commitFailure } from './import-commit-result.js';
import { readImportConflictDrawer, writeImportConflictDrawer } from './import-conflict-drawer-url.js';
import { ProcurementPreview } from './ProcurementPreview.js';
import { StandaloneProcurementPreview } from './StandaloneProcurementPreview.js';
import { ConfirmedArrivalPreview } from './ConfirmedArrivalPreview.js';
import { OwnerMapPreview } from './OwnerMapPreview.js';
import { BomImportPreview, canCommitBom } from './BomImportPreview.js';
import { useImportBatch } from './use-import-batch.js';
import { ImportWorkflow } from './import-workflow.js';
import { ImportSourceButton, ImportSourceDrawer } from './ImportSourceDrawer.js';
import { importBatchOrigin, importPreviewKeys, useImportSource } from './import-source.js';
import { OWNER_MAP_IMPORT_VIEW, ownerMapReturn } from './owner-map-return.js';

export function ImportBatchPage() {
  const { id = '' } = useParams();
  return <ImportBatchContent key={id} id={id} />;
}

function ImportBatchContent({ id }: { readonly id: string }) {
  const location = useLocation();
  const { state } = location;
  const [search, setParams] = useSearchParams();
  const back = search.get('view') === OWNER_MAP_IMPORT_VIEW ? ownerMapReturn(importBatchOrigin(state)) : importCenterReturn(location);
  const { load, retry, setSummary } = useImportBatch(id);
  const [request, setRequest] = useState<CommitRequest>({ kind: 'idle' });
  const [reasons, setReasons] = useState<readonly string[]>([]);
  const canImport = useCanWrite('imports.write');
  const canWriteRecords = useCanWrite('records.write');
  const canWriteLines = useCanWrite('lines.write');
  const browserTitle = load.kind === 'ready' ? `导入批次 · ${load.summary.file.originalName}` : '导入批次';
  return (
    <WorkbenchPage title="导入批次" browserTitle={browserTitle} action={<Link to={back.to} state={back.state}>{'label' in back ? back.label : '返回数据接入'}</Link>}>
      {load.kind === 'ready' ? <ImportBatchReady
        id={id}
        search={search.toString()}
        setSearch={(value) => setParams(value, { state })}
        summary={load.summary}
        request={request}
        setSummary={setSummary}
        setRequest={setRequest}
        reasons={reasons}
        setReasons={setReasons}
        canImport={canImport && (load.summary.template !== 'batch-confirmed-arrival-v1' || canWriteRecords)
          && (load.summary.template !== 'owner-map-v1' || canWriteLines)}
      /> : load.kind === 'loading' ? <p role="status">正在读取导入批次</p> : (
        <Alert type="error" title={load.message} action={<Button onClick={retry}>重试</Button>} />
      )}
    </WorkbenchPage>
  );
}

export function importCenterReturn({ pathname, search, state }: { readonly pathname: string; readonly search: string; readonly state: unknown }) {
  const origin = importBatchOrigin(state);
  const returnFocus = detailReturnState(origin, pathname);
  const productOrigin = typeof origin === 'object' && origin !== null && 'productOrigin' in origin ? origin.productOrigin : undefined;
  return {
    to: { pathname: '/imports', search: writeUrlState(search, importPreviewKeys) },
    state: productOrigin === undefined ? returnFocus : { ...returnFocus, productOrigin },
  };
}

type ImportBatchReadyProps = {
  readonly id: string;
  readonly search: string;
  readonly setSearch: (value: URLSearchParams) => void;
  readonly summary: ImportBatchSummary;
  readonly request: CommitRequest;
  readonly setSummary: (value: ImportBatchSummary) => void;
  readonly setRequest: (value: CommitRequest) => void;
  readonly reasons: readonly string[];
  readonly setReasons: (value: readonly string[]) => void;
  readonly canImport: boolean;
};

function ImportBatchReady(props: ImportBatchReadyProps) {
  const { id, summary } = props;
  const canReviewAliases = useCanWrite('master.review');
  const isReplay = reusedBatchId(summary) !== undefined;
  const canEdit = props.canImport && summary.status === 'parsed' && !isReplay && canCommitBom(summary);
  return (
    <>
      <ImportWorkflow stage={summary.status} />
      <Flex vertical gap={space[3]}>
        <BatchOverview summary={summary} />
        {summary.hasProcurementPreview === true ? <ProcurementPreview key={id} summary={summary} /> : <StandaloneProcurementPreview key={id} summary={summary} />}
        <TemplatePreview key={id} summary={summary} />
        <ImportBatchReview {...props} canEdit={canEdit} canReviewAliases={canReviewAliases} />
        {summary.status === 'parsed' || isReplay ? null :
          <ImportBatchReceipt summary={summary} request={props.request} canReviewAliases={canReviewAliases} />}
      </Flex>
      {canEdit && !needsCorrectedWorkbook(summary.template) ? <ImportConflictPortal id={id} summary={summary} setSummary={props.setSummary}
        isOpen={readImportConflictDrawer(props.search)}
        onClose={() => props.setSearch(writeImportConflictDrawer({ search: props.search, isOpen: false }))} /> : null}
    </>
  );
}

function TemplatePreview({ summary }: { readonly summary: ImportBatchSummary }) {
  if (summary.template === 'batch-confirmed-arrival-v1') return <ConfirmedArrivalPreview summary={summary} />;
  if (summary.template === 'owner-map-v1' && summary.status !== 'failed') return <OwnerMapPreview summary={summary} />;
  return summary.template === 'bom-v1' ? <BomImportPreview summary={summary} /> : null;
}

function BatchOverview({ summary }: { readonly summary: ImportBatchSummary }) {
  const { search, state } = useLocation();
  const replayOf = reusedBatchId(summary);
  return (
    <div style={{ ...surfaceStyle(), padding: space[3] }}>
      <Descriptions size="small" column={1} styles={{ content: { overflowWrap: 'anywhere' } }}
        items={[
          { key: 'file', label: '文件', children: <Typography.Text strong>{summary.file.originalName}</Typography.Text> },
          ...(summary.factoryParty === null ? [] : [{ key: 'factory', label: '代工厂', children: summary.factoryParty.displayName }]),
          ...factoryReportDescriptions(summary.source),
          ...factoryRevisionDescriptions(summary.source?.revisionApproval, { search, state }),
        ]} />
      <ImportBatchBanner template={summary.template} createdAt={summary.createdAt} committedAt={summary.committedAt} coverage={summary.coverage ?? 'full_snapshot'} />
      <BatchResult summary={summary} />
      {replayOf === undefined ? null : (
        <Link to={{ pathname: `/imports/${encodeURIComponent(replayOf)}`, search: writeUrlState(search, importPreviewKeys) }}
          state={state}>查看原导入批次</Link>
      )}
      {summary.status === 'failed' ? <Alert type="error" showIcon title="解析失败" description={summary.error || undefined} /> : null}
    </div>
  );
}

function reusedBatchId(summary: ImportBatchSummary) {
  return summary.procurementReplayOf ?? summary.source?.replayOf;
}

function factoryReportDescriptions(source: ImportBatchSummary['source']) {
  const reportDay = source?.reportDay;
  return [
    ...(reportDay === undefined ? [] : [{ key: 'report-day', label: '报表业务日', children: <time dateTime={reportDay}>{reportDay}</time> }]),
    ...(source?.historyOnly === true ? [{ key: 'publication', label: '发布结果', children: '已归档为历史厂报。' }] : []),
  ];
}

function factoryRevisionDescriptions(approval: FactoryReportRevision | undefined, location: { readonly search: string; readonly state: unknown }) {
  if (approval === undefined) return [];
  const search = writeUrlState(location.search, importPreviewKeys);
  return [
    { key: 'replaced-factory', label: '被替代批次', children: (
      <Link to={{ pathname: `/imports/${encodeURIComponent(approval.replacesBatchId)}`, search }} state={location.state}>查看被替代厂报</Link>
    ) },
    { key: 'revision-approver', label: '批准人', children: approval.approvedBy },
    { key: 'revision-reason', label: '修订理由', children: approval.reason },
    { key: 'revision-evidence', label: '修订依据', children: approval.evidenceRef },
  ];
}

function ImportBatchReceipt({ summary, request, canReviewAliases }: {
  readonly summary: ImportBatchSummary;
  readonly request: CommitRequest;
  readonly canReviewAliases: boolean;
}) {
  if (summary.status === 'failed') return null;
  const hasOrderSource = summary.status === 'committed' && ['po-master-v1', 'factory-progress-v1'].includes(summary.template);
  return <SectionGroup title="提交结果">
    <Flex vertical align="start" gap={space[1]} style={{ ...surfaceStyle(), padding: space[3] }}>
      {summary.source?.historyOnly === true ? null : <ImportCommitPanel summary={commitSummary(summary, canReviewAliases)} request={request} />}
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

function ImportBatchReview({ canEdit, canReviewAliases, summary, ...props }: ImportBatchReadyProps & {
  readonly canEdit: boolean;
  readonly canReviewAliases: boolean;
}) {
  const [isDeciding, setDeciding] = useState(false);
  const isBusy = isDeciding || props.request.kind === 'pending';
  const hasConflicts = summary.unresolvedConflicts > 0;
  const save = { id: props.id, revision: summary.revision, setSummary: props.setSummary, setRequest: props.setRequest };
  return (
    <>
      {summary.issueGroups.length === 0 && !hasConflicts ? null : <SectionGroup title="导入问题">
        <Flex vertical gap={space[1]} align="start" style={{ ...surfaceStyle(), padding: space[3] }}>
          <IssueGroups summary={summary} canEdit={canEdit} isDeciding={isDeciding} isBusy={isBusy} onDecide={() => {
            setDeciding(true);
            void decide({ ...save, decisions: summary.decisions, setReasons: props.setReasons }).finally(() => setDeciding(false));
          }} />
          {props.reasons.map((reason) => <Alert key={reason} type="error" title={reason} />)}
          {hasConflicts && needsCorrectedWorkbook(summary.template) ? <Alert type="warning" title="请核对冲突行，修正或重新导出表格后再上传。" /> : null}
          {canEdit && hasConflicts && !needsCorrectedWorkbook(summary.template) ? <Button type="primary" disabled={isBusy}
            onClick={() => props.setSearch(writeImportConflictDrawer({ search: props.search, isOpen: true }))}>处理冲突（{summary.unresolvedConflicts}）</Button> : null}
        </Flex>
      </SectionGroup>}
      {canEdit ? <SectionGroup title="提交导入">
        <div style={{ ...surfaceStyle(), padding: space[3] }}>
          <ImportCommitPanel summary={commitSummary(summary, canReviewAliases)} request={props.request} disabled={isDeciding} onCommit={() => { void commit(save); }} />
        </div>
      </SectionGroup> : null}
    </>
  );
}


function needsCorrectedWorkbook(template: ImportBatchSummary['template']) {
  return template === 'batch-confirmed-arrival-v1' || template === 'owner-map-v1';
}

function IssueGroups({ summary, canEdit, isDeciding, isBusy, onDecide }: {
  readonly summary: ImportBatchSummary;
  readonly canEdit: boolean;
  readonly isDeciding: boolean;
  readonly isBusy: boolean;
  readonly onDecide: () => void;
}) {
  if (summary.issueGroups.length === 0) return null;
  const isRecorded = summary.decisions.issueDecisions.DATE_NO_YEAR === 'fill_file_year';
  return <ul style={{ margin: 0, paddingInlineStart: space[3] }}>{summary.issueGroups.map((group) => (
    <li key={group.code}>
      {issueGroupText(group)}
      {group.code === 'DATE_NO_YEAR' && isRecorded ? <Typography.Text type="secondary"> · 已记录按文件年份补年</Typography.Text> : null}
      {canEdit && summary.template === 'po-master-v1' && group.code === 'DATE_NO_YEAR' && group.availableDecisions.includes('fill_file_year') && !isRecorded ? (
        <Flex gap={space[1]} align="center" wrap style={{ marginBlock: space[1] }}>
          <Button loading={isDeciding} disabled={isBusy} onClick={onDecide}>记录补年选择</Button>
          <Typography.Text type="secondary">已解析日期以预览为准。</Typography.Text>
        </Flex>
      ) : null}
    </li>
  ))}</ul>;
}

async function decide(input: {
  readonly id: string;
  readonly revision: number;
  readonly decisions: ImportBatchSummary['decisions'];
  readonly setSummary: (value: ImportBatchSummary) => void;
  readonly setRequest: (value: CommitRequest) => void;
  readonly setReasons: (value: readonly string[]) => void;
}) {
  try {
    const summary = await apiSend({
      path: `/api/v1/imports/${input.id}/decisions`,
      method: 'PUT',
      body: { ...decisionsWithDateDecision({ decisions: input.decisions, choice: 'fill_file_year' }), expectedRevision: input.revision },
      headers: { 'Idempotency-Key': `decide:${input.id}:${input.revision}` },
      schema: ImportBatchSummarySchema,
    });
    applySummary({ summary, setSummary: input.setSummary, setRequest: input.setRequest });
    input.setReasons([]);
  } catch (error) {
    const message = apiErrorMessage(error);
    if (message === undefined) throw error;
    input.setReasons([message]);
  }
}

async function commit(input: {
  readonly id: string;
  readonly revision: number;
  readonly setSummary: (value: ImportBatchSummary) => void;
  readonly setRequest: (value: CommitRequest) => void;
}) {
  input.setRequest({ kind: 'pending' });
  try {
    applySummary({
      summary: await apiSend({ path: `/api/v1/imports/${input.id}/commit`, method: 'POST', body: { expectedRevision: input.revision }, headers: { 'Idempotency-Key': `commit:${input.id}:${input.revision}` }, schema: ImportBatchSummarySchema }),
      setSummary: input.setSummary,
      setRequest: input.setRequest,
    });
  } catch (error) {
    const failure = commitFailure(error);
    if (failure === undefined) throw error;
    input.setRequest(failure);
  }
}

function applySummary(input: {
  readonly summary: ImportBatchSummary;
  readonly setSummary: (value: ImportBatchSummary) => void;
  readonly setRequest: (value: CommitRequest) => void;
}) {
  input.setSummary(input.summary);
  input.setRequest({ kind: 'idle' });
}
