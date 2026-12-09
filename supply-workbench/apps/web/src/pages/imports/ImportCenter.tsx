import { Link, useLocation, useNavigate } from 'react-router';
import { Alert, Flex, Typography } from 'antd';
import { selectedTemplate } from '../../features/imports/index.js';
import { useActorId, useCan, useCanWrite } from '../../shared/actor.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';
import { ImportBatchHistory } from './ImportBatchHistory.js';
import { ImportFileSection } from './import-file-section.js';
import { ImportUploadStatus } from './import-upload-status.js';
import { ImportWorkflow } from './import-workflow.js';
import { OWNER_MAP_IMPORT_VIEW, ownerMapReturn } from './owner-map-return.js';
import { CONFIRMED_ARRIVAL_IMPORT_VIEW, confirmedArrivalReturn, dedicatedImportOf, ownerMapImport, YINONG_IMPORT_PATH, YINONG_IMPORT_VIEW, type DedicatedImport } from './dedicated-import.js';
import { FixedFactoryStatus, useImportFactories } from './import-factory-fields.js';
import { useImportUpload, type ImportUpload } from './use-import-upload.js';
import './import-center.css';

export { FactorySelect } from './import-factory-fields.js';

const uploadPanel = { ...surfaceStyle(), padding: space[3] };

export function ImportCenter() {
  const canImport = useCanWrite('imports.write');
  const { search } = useLocation();
  const view = new URLSearchParams(search).get('view') ?? '';
  switch (view) {
    case OWNER_MAP_IMPORT_VIEW: return <OwnerMapImportPage />;
    case CONFIRMED_ARRIVAL_IMPORT_VIEW:
    case YINONG_IMPORT_VIEW: return <ScopedImportPage key={view} view={view} />;
    default: {
      const dedicated = dedicatedImportOf(view);
      return (
        <WorkbenchPage title={dedicated?.title ?? '数据接入'}
          action={dedicated === null ? <ImportReviewLink /> : undefined}>
          {canImport && view !== 'history' ? <ImportUploadForm key={view} dedicated={dedicated} /> : null}
          <ImportBatchHistory />
        </WorkbenchPage>
      );
    }
  }
}

function ImportReviewLink() {
  const canReview = useCan('master.review');
  return canReview ? <Link to="/master" className="import-entry-link">关联待处理</Link> : null;
}

function OwnerMapImportPage() {
  const canAssign = useCanWrite('lines.write');
  const { state } = useLocation();
  const back = ownerMapReturn(state);
  return <WorkbenchPage title={ownerMapImport.title} action={<Link to={back.to} state={back.state}>{back.label}</Link>}>
    {canAssign ? <ImportUploadForm dedicated={ownerMapImport} /> : <Alert type="info" title="请由采购或管理员导入负责人映射。" />}
  </WorkbenchPage>;
}

function ScopedImportPage({ view }: { readonly view: typeof CONFIRMED_ARRIVAL_IMPORT_VIEW | typeof YINONG_IMPORT_VIEW }) {
  const canImport = useCanWrite('imports.write');
  const canWriteRecords = useCanWrite('records.write');
  const { state } = useLocation();
  const dedicated = dedicatedImportOf(view);
  if (dedicated === null) return null;
  const isArrival = view === CONFIRMED_ARRIVAL_IMPORT_VIEW;
  const back = isArrival ? confirmedArrivalReturn(state) : { to: '/imports', state: undefined, label: '返回数据接入' };
  return <WorkbenchPage title={dedicated.title} showIdentity action={<Link className="import-entry-link" to={back.to} state={back.state}>{back.label}</Link>}>
    {canImport && (!isArrival || canWriteRecords) ? <ImportUploadForm dedicated={dedicated} />
      : <Alert type="info" title={isArrival ? '请由采购或管理员回填确认日。' : '请由有导入权限的人员处理宜侬厂报。'} />}
  </WorkbenchPage>;
}

function ImportUploadForm({ dedicated }: { readonly dedicated: DedicatedImport | null }) {
  const actorId = useActorId();
  const canWriteRecords = useCanWrite('records.write');
  const canWriteLines = useCanWrite('lines.write');
  return <ImportUpload key={`${actorId ?? ''}/${canWriteRecords}/${canWriteLines}`} dedicated={dedicated}
    canWriteRecords={canWriteRecords} canWriteLines={canWriteLines} />;
}

function ImportUpload({ dedicated, canWriteRecords, canWriteLines }: {
  readonly dedicated: DedicatedImport | null;
  readonly canWriteRecords: boolean;
  readonly canWriteLines: boolean;
}) {
  const navigate = useNavigate();
  const { search, state } = useLocation();
  const intake = useImportUpload({
    dedicated,
    onPreview: (pathname) => { void navigate({ pathname, search }, dedicated === null ? undefined : { state }); },
  });
  const factories = useImportFactories(factoryScope(dedicated, intake.upload));
  return (
    <>
      <ImportWorkflow stage={workflowStage(intake.upload)} />
      <div className="import-upload-grid">
        <UploadFilePanel dedicated={dedicated} intake={intake} factories={factories} />
        <div style={uploadPanel}>
          <SectionGroup title="识别与预览">
            <Flex vertical align="start" gap={space[1]} className="import-upload-result">
              <ImportUploadStatus intake={intake} dedicated={dedicated} factories={factories} canWriteRecords={canWriteRecords} canWriteLines={canWriteLines} />
            </Flex>
          </SectionGroup>
        </div>
      </div>
    </>
  );
}

function UploadFilePanel({ dedicated, intake, factories }: {
  readonly dedicated: DedicatedImport | null;
  readonly intake: ReturnType<typeof useImportUpload>;
  readonly factories: ReturnType<typeof useImportFactories>;
}) {
  const isFixedFactory = dedicated?.template === 'factory-progress-v1';
  return <div id="import-file" tabIndex={-1} style={uploadPanel}>
    {dedicated === null ? null : <Typography.Paragraph className="import-upload-hint">{dedicated.hint}</Typography.Paragraph>}
    {isFixedFactory ? <div className="import-factory-status"><FixedFactoryStatus factories={factories} /></div> : null}
    <ImportFileSection templates={dedicated === null ? 'pilot' : isFixedFactory ? 'factory' : 'none'}
      fileName={intake.upload.kind === 'idle' ? null : intake.upload.request.fileName} onFile={(file) => { void intake.selectFile(file); }} />
    {dedicated === null ? <Link to={YINONG_IMPORT_PATH} className="import-entry-link">导入宜侬厂报</Link> : null}
  </div>;
}

function factoryScope(dedicated: DedicatedImport | null, upload: ImportUpload) {
  if (dedicated?.template === 'factory-progress-v1') return 'yinong';
  const template = upload.kind === 'ready' ? selectedTemplate(upload.draft.choice) : upload.kind === 'starting' ? upload.template : null;
  return template === 'factory-progress-v1' ? 'manual' : null;
}

function workflowStage(upload: ImportUpload) {
  if (upload.kind === 'idle') return 'choose';
  if (upload.kind === 'detect-failed' || upload.kind === 'no-match' || (upload.kind === 'ready' && upload.message !== undefined)) return 'failed';
  return 'parse';
}
