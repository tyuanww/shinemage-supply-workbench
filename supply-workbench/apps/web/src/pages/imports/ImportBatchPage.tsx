import { useState, type ReactNode } from 'react';
import { Link, useLocation, useParams, useSearchParams, type Location } from 'react-router';
import { Alert, Button, Descriptions, Flex, Typography } from 'antd';
import { ImportBatchSummarySchema, type ImportBatchSummary } from '@sw/contracts';
import { type FactoryReportRevision } from '@sw/domain';
import { apiErrorMessage, apiSend } from '../../shared/api/client.js';
import { useCanWrite } from '../../shared/actor.js';
import { detailReturnState } from '../../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { decisionsWithDateDecision, issueGroupText } from '../../features/imports/index.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';
import { BatchResult, ImportBatchBanner } from './import-batch-banner.js';
import { ImportBatchReceipt } from './ImportBatchReceipt.js';
import { ImportConflictPortal } from './ImportConflictPortal.js';
import { commitSummary, ImportCommitPanel, type CommitRequest } from './import-commit-panel.js';
import { commitFailure } from './import-commit-result.js';
import { readImportConflictDrawer, writeImportConflictDrawer } from './import-conflict-drawer-url.js';
import { ProcurementPreview } from './ProcurementPreview.js';
import { StandaloneProcurementPreview } from './StandaloneProcurementPreview.js';
import { ConfirmedArrivalPreview } from './ConfirmedArrivalPreview.js';
import { OwnerMapPreview } from './OwnerMapPreview.js';
import { BomImportPreview, bomCommitFailureText, canCommitBom } from './BomImportPreview.js';
import { useImportBatch } from './use-import-batch.js';
import { ImportWorkflow } from './import-workflow.js';
import { importBatchOrigin, importPreviewKeys } from './import-source.js';
import { OWNER_MAP_IMPORT_VIEW, ownerMapReturn } from './owner-map-return.js';
import { CONFIRMED_ARRIVAL_IMPORT_VIEW, confirmedArrivalReturn } from './dedicated-import.js';
import './import-batch.css';

export function ImportBatchPage() {
  const { id = '' } = useParams();
  return <ImportBatchContent key={id} id={id} />;
}

function ImportBatchContent({ id }: { readonly id: string }) {
  const location = useLocation();
  const { state } = location;
  const [search, setParams] = useSearchParams();
  const back = batchReturn(location, search.get('view'));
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

function batchReturn(location: Location, view: string | null) {
  const origin = importBatchOrigin(location.state);
  if (view === OWNER_MAP_IMPORT_VIEW) return ownerMapReturn(origin);
  if (view === CONFIRMED_ARRIVAL_IMPORT_VIEW) return confirmedArrivalReturn(origin);
  return importCenterReturn(location);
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
        {summary.status !== 'committed' && !isReplay ? null :
          <ImportBatchReceipt isReplay={isReplay} summary={summary} request={props.request} canReviewAliases={canReviewAliases} />}
        <ImportBatchReview {...props} canEdit={canEdit} canReviewAliases={canReviewAliases}>
          {summary.hasProcurementPreview === true ? <ProcurementPreview key={id} summary={summary} /> : <StandaloneProcurementPreview key={id} summary={summary} />}
          <TemplatePreview key={id} summary={summary} />
        </ImportBatchReview>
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

function ImportBatchReview({ canEdit, canReviewAliases, summary, children, ...props }: ImportBatchReadyProps & {
  readonly canEdit: boolean;
  readonly canReviewAliases: boolean;
  readonly children: ReactNode;
}) {
  const [isDeciding, setDeciding] = useState(false);
  const isBusy = isDeciding || props.request.kind === 'pending';
  const hasConflicts = summary.unresolvedConflicts > 0;
  const save = { id: props.id, revision: summary.revision, setSummary: props.setSummary, setRequest: props.setRequest };
  return (
    <>
      {showPreviewControls(summary, canEdit) ? <SectionGroup title="核对本次变更">
        <Flex vertical gap={space[2]} style={{ ...surfaceStyle(), padding: space[3] }}>
          <PreviewBlock summary={summary} />
          {canEdit && hasConflicts && !needsCorrectedWorkbook(summary.template) ? <Button className="import-touch-action" disabled={isBusy} style={{ alignSelf: 'start' }}
            onClick={() => props.setSearch(writeImportConflictDrawer({ search: props.search, isOpen: true }))}>处理冲突（{summary.unresolvedConflicts}）</Button> : null}
          {canEdit ? <ImportCommitPanel summary={commitSummary(summary, canReviewAliases)} request={props.request} disabled={isDeciding} onCommit={() => { void commit(save); }} /> : null}
        </Flex>
      </SectionGroup> : null}
      {children}
      {summary.issueGroups.length === 0 && !hasConflicts ? null : <SectionGroup title="导入问题">
        <Flex vertical gap={space[1]} align="start" style={{ ...surfaceStyle(), padding: space[3] }}>
          <IssueGroups summary={summary} canEdit={canEdit} isDeciding={isDeciding} isBusy={isBusy} onDecide={() => {
            setDeciding(true);
            void decide({ ...save, decisions: summary.decisions, setReasons: props.setReasons }).finally(() => setDeciding(false));
          }} />
          {props.reasons.map((reason) => <Alert key={reason} type="error" title={reason} />)}
        </Flex>
      </SectionGroup>}
    </>
  );
}

function needsCorrectedWorkbook(template: ImportBatchSummary['template']) {
  return template === 'batch-confirmed-arrival-v1' || template === 'owner-map-v1';
}

function showPreviewControls(summary: ImportBatchSummary, canEdit: boolean) {
  return summary.status === 'parsed' && reusedBatchId(summary) === undefined && (canEdit || !canCommitBom(summary));
}

function PreviewBlock({ summary }: { readonly summary: ImportBatchSummary }) {
  if (!canCommitBom(summary)) {
    return <Alert type="warning" title={bomCommitFailureText(summary.bomPreview === undefined ? 'BOM_PREVIEW_REQUIRED' : 'BOM_PREVIEW_CHANGED')} />;
  }
  if (summary.unresolvedConflicts === 0) {
    const removed = summary.bomPreview?.groups.flatMap(({ parts }) => parts).filter(({ kind }) => kind === 'removed').length ?? 0;
    return removed === 0 ? null : <Alert type="warning" title={`本批将移除 ${removed} 条子件关联，请核对完整 BOM。`} />;
  }
  const conflict = summary.issueGroups.find(({ severity }) => severity === 'conflict');
  return <Alert type="warning" title={conflict === undefined ? '请先核对冲突行。' : issueGroupText(conflict)}
    description={needsCorrectedWorkbook(summary.template) ? '请修正或重新导出表格，再上传预览。' : undefined} />;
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
