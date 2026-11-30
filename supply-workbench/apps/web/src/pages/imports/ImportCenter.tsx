import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Alert, Button, Collapse, Flex, Form, Input, Select, Typography } from 'antd';
import { DetectResponseSchema, type DetectResponse } from '@sw/contracts';
import type { TemplateId } from '@sw/domain';
import { apiUpload } from '../../shared/api/client.js';
import { canSubmitImport, recommendedTemplate, selectedTemplate, templateNeedsFactory, type ImportTypeChoice } from '../../features/imports/index.js';
import { ImportDetectionDetails, ImportTypeChoices } from './import-type-choice.js';
import { useCanWrite } from '../../shared/actor.js';
import { loadPartyOptions } from '../../features/master-data/index.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { SectionGroup } from '../../shared/ui/section.js';
import { space } from '../../theme/tokens.js';
import { ImportBatchHistory } from './ImportBatchHistory.js';
import { ImportFileSection } from './import-file-section.js';
import { ImportWorkflow } from './import-workflow.js';
import { OWNER_MAP_IMPORT_VIEW, ownerMapReturn } from './owner-map-return.js';
import { dedicatedImportOf, ownerMapImport, type DedicatedImport } from './dedicated-import.js';
import { importErrorMessage, startImportPreview } from './import-start.js';
import './import-center.css';

const uploadPanel = { ...surfaceStyle(), padding: space[3] };

type FactoryLoad =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly items: readonly { readonly id: string; readonly displayName: string }[]; readonly total: number };

type DetectLoad =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading'; readonly fileName: string }
  | { readonly kind: 'ready'; readonly fileName: string; readonly generation: number; readonly value: DetectResponse }
  | { readonly kind: 'failed'; readonly fileName: string; readonly message: string };

export function ImportCenter() {
  const canImport = useCanWrite('imports.write');
  const { search } = useLocation();
  const view = new URLSearchParams(search).get('view');
  if (view === OWNER_MAP_IMPORT_VIEW) return <OwnerMapImportPage />;
  const dedicated = dedicatedImportOf(view);
  return (
    <WorkbenchPage title={dedicated?.title ?? '数据接入'}>
      {canImport && view !== 'history' ? <ImportUploadForm key={dedicated?.template ?? 'all'} dedicated={dedicated} /> : null}
      <ImportBatchHistory />
    </WorkbenchPage>
  );
}

function OwnerMapImportPage() {
  const canAssign = useCanWrite('lines.write');
  const { state } = useLocation();
  const back = ownerMapReturn(state);
  return <WorkbenchPage title={ownerMapImport.title} action={<Link to={back.to} state={back.state}>{back.label}</Link>}>
    {canAssign ? <ImportUploadForm dedicated={ownerMapImport} /> : <Alert type="info" title="请由采购或管理员导入负责人映射。" />}
  </WorkbenchPage>;
}

// eslint-disable-next-line max-lines-per-function, complexity
function ImportUploadForm({ dedicated }: { readonly dedicated: DedicatedImport | null }) {
  const navigate = useNavigate();
  const { search, state } = useLocation();
  const canWriteRecords = useCanWrite('records.write');
  const canWriteLines = useCanWrite('lines.write');
  const [detectLoad, setDetectLoad] = useState<DetectLoad>({ kind: 'idle' });
  const [manualChoice, setManualChoice] = useState<TemplateId | null>(null);
  const [factoryPartyId, setFactoryPartyId] = useState('');
  const [factoryAttestation, setFactoryAttestation] = useState('');
  const [factories, setFactories] = useState<FactoryLoad>({ kind: 'idle' });
  const [error, setError] = useState('');
  const [isStarting, setStarting] = useState(false);
  const generation = useRef(0);
  const detected = detectLoad.kind === 'ready' ? detectLoad.value : null;
  const candidates = detected?.candidates ?? [];
  const choice: ImportTypeChoice = dedicated !== null ? { kind: 'selected', template: dedicated.template }
    : manualChoice === null ? recommendedTemplate(candidates) : { kind: 'selected', template: manualChoice };
  const chosen = selectedTemplate(choice);
  const shouldAskFactory = chosen !== null && templateNeedsFactory(chosen);
  const isArrivalBlocked = chosen === 'batch-confirmed-arrival-v1' && !canWriteRecords;
  const isOwnerMapBlocked = chosen === 'owner-map-v1' && !canWriteLines;
  const canStart = detected !== null && !isArrivalBlocked && !isOwnerMapBlocked && canSubmitImport({
    choice,
    candidates: dedicated === null ? candidates : candidates.filter((candidate) => candidate.template === dedicated.template && candidate.score === 100),
    factoryPartyId: factoryPartyId === '' ? null : factoryPartyId,
  });
  useEffect(() => {
    if (!shouldAskFactory) {
      setFactories({ kind: 'idle' });
      return undefined;
    }
    let isActive = true;
    void readFactories({
      isCurrent: () => isActive,
      setFactories,
      setFactoryPartyId,
    });
    return () => { isActive = false; };
  }, [shouldAskFactory]);
  const selectFile = (file: File) => {
    if (isStarting) return;
    const nextGeneration = generation.current + 1;
    generation.current = nextGeneration;
    setDetectLoad({ kind: 'loading', fileName: file.name });
    setManualChoice(null);
    setFactoryPartyId('');
    setFactoryAttestation('');
    setFactories({ kind: 'idle' });
    setError('');
    void detect({
      file,
      generation: nextGeneration,
      isCurrent: () => generation.current === nextGeneration,
      setDetectLoad,
    });
  };
  return (
    <>
      <ImportWorkflow stage={detectLoad.kind === 'idle' ? 'choose' : detectLoad.kind === 'failed' || error !== '' ? 'failed' : 'parse'} />
      <div className="import-upload-grid">
        <div id="import-file" tabIndex={-1} style={uploadPanel}>
          {dedicated === null ? null : <Typography.Paragraph>{dedicated.hint}</Typography.Paragraph>}
          <ImportFileSection showPilotTemplates={dedicated === null} fileName={detectLoad.kind === 'idle' ? null : detectLoad.fileName} isStarting={isStarting} onFile={selectFile} />
        </div>
        <div style={uploadPanel}>
          <SectionGroup title="解析设置">
            <Flex vertical align="start" gap={space[1]}>
              <DetectStatus load={detectLoad} />
              {detected === null ? null : dedicated !== null ? (
                canStart ? <Typography.Text>{dedicated.detected}</Typography.Text>
                  : <Alert type="warning" title={dedicated.invalid} />
              ) : (
                <DetectResult detected={detected} choice={choice} disabled={isStarting} onChoose={(template) => {
                  setManualChoice(template);
                  setFactoryPartyId('');
                  setFactoryAttestation('');
                  setError('');
                }} factoryPartyId={factoryPartyId} factories={factories} onFactory={(partyId) => {
                  setFactoryPartyId(partyId);
                  setFactoryAttestation('');
                  setError('');
                }} attestation={{ value: factoryAttestation, onChange: (value) => {
                  setFactoryAttestation(value);
                  setError('');
                } }} />
              )}
              {isArrivalBlocked ? <Alert type="info" title="请由采购或管理员导入采购确认到货日。" /> : null}
              {isOwnerMapBlocked ? <Alert type="info" title="请由采购或管理员导入负责人映射。" /> : null}
              <Button type="primary" loading={isStarting} disabled={!canStart || isStarting} onClick={() => {
                if (detectLoad.kind !== 'ready' || detectLoad.generation !== generation.current || chosen === null || !canStart || isStarting) return;
                setStarting(true);
                setError('');
                void startImportPreview({
                  detected: detectLoad.value, template: chosen, factoryPartyId, factoryAttestation,
                  navigate: (pathname) => { void navigate({ pathname, search }, dedicated === null ? undefined : { state }); },
                  setError,
                })
                  .finally(() => setStarting(false));
              }}>开始解析</Button>
              {error === '' ? null : <Alert type="error" showIcon title={error} />}
              {detected === null ? null : <ImportDetectionDetails candidates={detected.candidates} />}
            </Flex>
          </SectionGroup>
        </div>
      </div>
    </>
  );
}

function DetectStatus({ load }: { readonly load: DetectLoad }) {
  if (load.kind === 'idle') return <Typography.Text type="secondary">上传文件后查看识别结果。</Typography.Text>;
  if (load.kind === 'loading') return <Typography.Text type="secondary" role="status">正在识别文件…</Typography.Text>;
  if (load.kind === 'failed') return <Alert type="error" showIcon title={load.message} />;
  return null;
}

function DetectResult(props: {
  readonly detected: DetectResponse;
  readonly choice: ImportTypeChoice;
  readonly disabled: boolean;
  readonly onChoose: (template: TemplateId) => void;
  readonly factoryPartyId: string;
  readonly factories: FactoryLoad;
  readonly onFactory: (value: string) => void;
  readonly attestation: FactoryAttestationInput;
}) {
  const chosen = selectedTemplate(props.choice);
  const shouldAskFactory = chosen !== null && templateNeedsFactory(chosen);
  return (
    <Form disabled={props.disabled} layout="vertical" style={{ width: '100%', maxWidth: 420 }}>
      <Form.Item label="导入类型" htmlFor="import-template" style={{ marginBottom: space[2] }}>
        <ImportTypeChoices candidates={props.detected.candidates} choice={props.choice} onChoose={props.onChoose} />
      </Form.Item>
      {shouldAskFactory ? (
        <Form.Item label="代工厂" htmlFor="import-factory" required style={{ marginBottom: space[2] }}>
          <FactorySelect factoryPartyId={props.factoryPartyId} factories={props.factories} onFactory={props.onFactory} />
          <FactoryGuidance />
        </Form.Item>
      ) : null}
      {shouldAskFactory && props.factoryPartyId !== '' ? <FactoryAttestationField {...props.attestation} /> : null}
    </Form>
  );
}

type FactoryAttestationInput = { readonly value: string; readonly onChange: (value: string) => void };

function FactoryAttestationField({ value, onChange }: FactoryAttestationInput) {
  return <Collapse ghost size="small" items={[{
    key: 'factory-attestation',
    label: value.trim() === '' ? '填写厂报签发声明' : '已填写厂报签发声明',
    children: <Form.Item label="厂报签发声明" htmlFor="import-factory-attestation" style={{ marginBottom: space[2] }}>
      <Input id="import-factory-attestation" name="factory-attestation" className="import-factory-attestation" type="password" autoComplete="off"
        autoCorrect="off" autoCapitalize="none" spellCheck={false} aria-describedby="import-factory-attestation-hint"
        value={value} onChange={(event) => onChange(event.target.value)} />
      <Typography.Text type="secondary" id="import-factory-attestation-hint">
        有业务日或整期修订的声明时，粘贴签发人给出的完整内容。
      </Typography.Text>
    </Form.Item>,
  }]} />;
}

function FactoryGuidance() {
  const canReview = useCanWrite('master.review');
  const guidance = (
    <>
      {canReview ? (
        <p>有待审核的工厂名称时，可在别名审核中关联或新建代工厂。<Link to="/master">去主数据审核别名</Link></p>
      ) : <p>请把代工厂全名和文件名提供给主数据审核人，处理完成后再回到数据接入选择。</p>}
      <a href="#import-file">返回选择文件</a>
    </>
  );
  return <Collapse ghost size="small" items={[{ key: 'missing-factory', label: '找不到代工厂？', children: guidance }]} />;
}

export function FactorySelect(props: {
  readonly factoryPartyId: string;
  readonly factories: FactoryLoad;
  readonly onFactory: (value: string) => void;
}) {
  const ready = readyFactories(props.factories);
  return (
    <>
      {factoryError(props.factories)}
      <Select
        id="import-factory"
        aria-required="true"
        placeholder="选择代工厂"
        style={{ width: '100%' }}
        loading={factoryLoading(props.factories)}
        value={factoryValue({ ready, factoryPartyId: props.factoryPartyId })}
        options={factoryOptions(ready)}
        onChange={props.onFactory}
      />
      {missingFactoryAlert(ready)}
    </>
  );
}

function readyFactories(value: FactoryLoad) {
  return value.kind === 'ready' ? value : undefined;
}

function factoryError(value: FactoryLoad) {
  return value.kind === 'failed' ? <Alert type="error" showIcon title={value.message ?? '代工厂没有读出来。'} /> : null;
}

function factoryLoading(value: FactoryLoad): boolean {
  return value.kind === 'loading' || value.kind === 'idle';
}

function factoryValue(input: { readonly ready: Extract<FactoryLoad, { readonly kind: 'ready' }> | undefined; readonly factoryPartyId: string }): string | null {
  if (input.ready === undefined || input.factoryPartyId === '') return null;
  return input.factoryPartyId;
}

function factoryOptions(ready: Extract<FactoryLoad, { readonly kind: 'ready' }> | undefined) {
  if (ready === undefined) return [];
  return ready.items.map((party) => ({ value: party.id, label: party.displayName }));
}

function missingFactoryAlert(ready: Extract<FactoryLoad, { readonly kind: 'ready' }> | undefined) {
  if (ready === undefined || ready.items.length >= ready.total) return null;
  return <Alert type="warning" title="还有代工厂没显示在这页" />;
}

async function readFactories(input: {
  readonly isCurrent: () => boolean;
  readonly setFactories: (value: FactoryLoad) => void;
  readonly setFactoryPartyId: (value: string) => void;
}): Promise<void> {
  if (!input.isCurrent()) return;
  input.setFactories({ kind: 'loading' });
  try {
    const loaded = await loadPartyOptions({ role: 'factory' });
    if (!input.isCurrent()) return;
    input.setFactories({ kind: 'ready', items: loaded.items, total: loaded.total });
  } catch (error) {
    if (!input.isCurrent()) return;
    input.setFactoryPartyId('');
    input.setFactories({ kind: 'failed', message: importErrorMessage(error, '代工厂没有读出来。') });
  }
}
async function detect(input: {
  readonly file: File;
  readonly generation: number;
  readonly isCurrent: () => boolean;
  readonly setDetectLoad: (value: DetectLoad) => void;
}) {
  const body = new FormData();
  body.set('file', input.file);
  try {
    const value = await apiUpload({ path: '/api/v1/imports/detect', body, schema: DetectResponseSchema });
    if (!input.isCurrent()) return;
    input.setDetectLoad({ kind: 'ready', fileName: input.file.name, generation: input.generation, value });
  } catch (error) {
    if (!input.isCurrent()) return;
    const message = importErrorMessage(error, '文件没有识别成功。请换一份 CSV 或 XLSX 再试。');
    input.setDetectLoad({ kind: 'failed', fileName: input.file.name, message });
  }
}
