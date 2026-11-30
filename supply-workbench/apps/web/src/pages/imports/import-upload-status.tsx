import { Alert, Button, Form, Typography } from 'antd';
import { templateIdLabel } from '@sw/domain';
import { canSubmitImport, selectedTemplate, templateNeedsFactory } from '../../features/imports/index.js';
import { space } from '../../theme/tokens.js';
import type { DedicatedImport } from './dedicated-import.js';
import { FactoryAttestationField, FactoryGuidance, FactorySelect, fixedFactoryId, type useImportFactories } from './import-factory-fields.js';
import { ImportDetectionDetails, ImportTypeChoices } from './import-type-choice.js';
import type { ImportUpload, useImportUpload } from './use-import-upload.js';

type StatusProps = {
  readonly intake: ReturnType<typeof useImportUpload>;
  readonly dedicated: DedicatedImport | null;
  readonly factories: ReturnType<typeof useImportFactories>;
  readonly canWriteRecords: boolean;
  readonly canWriteLines: boolean;
};
type ReadyUpload = Extract<ImportUpload, { readonly kind: 'ready' }>;

export function ImportUploadStatus(props: StatusProps) {
  const { upload } = props.intake;
  switch (upload.kind) {
    case 'idle': return <Typography.Text type="secondary">选择文件后查看识别结果。</Typography.Text>;
    case 'detecting': return <Typography.Text role="status">正在识别文件…</Typography.Text>;
    case 'detect-failed': return <Alert type="error" showIcon title={upload.message} />;
    case 'no-match': return <>
      <NoMatch dedicated={props.dedicated} />
      <ImportDetectionDetails candidates={upload.detected.candidates} />
    </>;
    case 'starting': return <Typography.Text role="status">
      {upload.isAutomatic ? `已识别${templateIdLabel(upload.template)}，正在打开预览…` : '正在打开预览…'}
    </Typography.Text>;
    case 'ready': return <ReadyFile {...props} upload={upload} />;
  }
}

function NoMatch({ dedicated }: { readonly dedicated: DedicatedImport | null }) {
  return dedicated === null ? <Alert type="warning" showIcon title="未识别到可用的导入模板" description="请更换文件，或下载模板核对表头后再上传。" />
    : <Alert type="warning" showIcon title={dedicated.invalid} />;
}

function ReadyFile(props: StatusProps & { readonly upload: ReadyUpload }) {
  const { upload, dedicated, factories, intake } = props;
  const { choice, detected } = upload.draft;
  const template = selectedTemplate(choice);
  const isFactory = template !== null && templateNeedsFactory(template);
  const factoryPartyId = isFactory && dedicated !== null ? fixedFactoryId(factories) : upload.draft.factoryPartyId;
  const blocked = blockedTemplate({ template, canWriteRecords: props.canWriteRecords, canWriteLines: props.canWriteLines });
  const canStart = blocked === null && canSubmitImport({ choice, candidates: detected.candidates, factoryPartyId });
  return <>
    {dedicated === null ? <TypeSetting upload={upload} intake={intake} /> : <Typography.Text>{dedicated.detected}</Typography.Text>}
    {isFactory ? <FactorySettings {...props} factoryPartyId={factoryPartyId} /> : null}
    {blocked === null ? null : <Alert type="info" title={blocked} />}
    <Button type="primary" disabled={!canStart} onClick={() => {
      if (template !== null && canStart) void intake.manualPreview(template, factoryPartyId);
    }}>预览变更</Button>
    {upload.message === undefined ? null : <Alert type="error" showIcon title={upload.message} />}
    <ImportDetectionDetails candidates={detected.candidates} />
  </>;
}

function TypeSetting({ upload, intake }: { readonly upload: ReadyUpload; readonly intake: StatusProps['intake'] }) {
  return <Form component={false}>
    <Form.Item label="导入类型" htmlFor="import-template" className="import-upload-setting">
      <ImportTypeChoices candidates={upload.draft.detected.candidates} choice={upload.draft.choice}
        onChoose={(template) => intake.editDraft((draft) => ({ ...draft, choice: { kind: 'selected', template }, factoryPartyId: '', factoryAttestation: '' }))} />
    </Form.Item>
  </Form>;
}

function FactorySettings({ upload, dedicated, factories, intake, factoryPartyId }: StatusProps & {
  readonly upload: ReadyUpload;
  readonly factoryPartyId: string;
}) {
  return <Form layout="vertical" component={false}>
    {dedicated === null ? <Form.Item label="代工厂" htmlFor="import-factory" required className="import-upload-setting" style={{ marginBottom: space[2] }}>
      <FactorySelect factoryPartyId={factoryPartyId} factories={factories} onFactory={(partyId) => {
        intake.editDraft((draft) => ({ ...draft, factoryPartyId: partyId, factoryAttestation: '' }));
      }} />
      <FactoryGuidance />
    </Form.Item> : null}
    {factoryPartyId === '' ? null : <FactoryAttestationField value={upload.draft.factoryAttestation}
      onChange={(factoryAttestation) => intake.editDraft((draft) => ({ ...draft, factoryAttestation }))} />}
  </Form>;
}

function blockedTemplate({ template, canWriteRecords, canWriteLines }: Pick<StatusProps, 'canWriteRecords' | 'canWriteLines'> & {
  readonly template: ReturnType<typeof selectedTemplate>;
}): string | null {
  if (template === 'batch-confirmed-arrival-v1' && !canWriteRecords) return '请由采购或管理员导入采购确认到货日。';
  if (template === 'owner-map-v1' && !canWriteLines) return '请由采购或管理员导入负责人映射。';
  return null;
}
