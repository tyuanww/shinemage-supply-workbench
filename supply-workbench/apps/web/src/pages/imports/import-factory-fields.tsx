import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Alert, Collapse, Form, Input, Select, Typography } from 'antd';
import { loadFactoriesByName, loadPartyOptions } from '../../features/master-data/index.js';
import { useCanWrite } from '../../shared/actor.js';
import { space } from '../../theme/tokens.js';
import { YINONG_FACTORY_NAME } from './dedicated-import.js';
import { importErrorMessage } from './import-start.js';

type FactoryOption = { readonly id: string; readonly displayName: string };
type FactoryLoad =
  | { readonly kind: 'idle' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly message?: string }
  | { readonly kind: 'ready'; readonly items: readonly FactoryOption[]; readonly total: number };

type FactoryScope = 'manual' | 'yinong' | null;
type FactoryContext = { readonly scope: FactoryScope; readonly load: FactoryLoad };
const idle: FactoryLoad = { kind: 'idle' };

export function useImportFactories(scope: FactoryScope): FactoryLoad {
  const [context, setContext] = useState<FactoryContext>({ scope: null, load: idle });
  useEffect(() => {
    if (scope === null) return;
    let isActive = true;
    setContext({ scope, load: { kind: 'loading' } });
    void readFactories(scope).then((load) => {
      if (isActive) setContext({ scope, load });
    });
    return () => { isActive = false; };
  }, [scope]);
  return context.scope === scope ? context.load : idle;
}

async function readFactories(scope: Exclude<FactoryScope, null>): Promise<FactoryLoad> {
  try {
    if (scope === 'manual') return { kind: 'ready', ...await loadPartyOptions({ role: 'factory' }) };
    const factories = await loadFactoriesByName(YINONG_FACTORY_NAME);
    return { kind: 'ready', items: factories, total: factories.length };
  } catch (error) {
    return { kind: 'failed', message: importErrorMessage(error, '代工厂没有读出来。') };
  }
}

export function fixedFactoryId(load: FactoryLoad): string {
  return load.kind === 'ready' && load.total === 1 ? load.items[0]?.id ?? '' : '';
}

export function FixedFactoryStatus({ factories }: { readonly factories: FactoryLoad }) {
  if (factories.kind === 'failed') return <Alert type="error" showIcon
    title="暂时无法确认宜侬代工厂" description="请重新打开此入口。若仍无法确认，请联系主数据审核人。" />;
  if (factories.kind !== 'ready') return <Typography.Text type="secondary" role="status">正在确认宜侬代工厂…</Typography.Text>;
  if (factories.total !== 1) return <Alert type="warning" showIcon title={factories.total === 0 ? '没有找到宜侬代工厂' : '找到多个同名的宜侬代工厂'}
    description="请联系主数据审核人核对工厂名称和配置后，再回到此入口上传。" />;
  return <Typography.Text>代工厂 · {YINONG_FACTORY_NAME}</Typography.Text>;
}

type FactoryAttestationInput = { readonly value: string; readonly onChange: (value: string) => void };

export function FactoryAttestationField({ value, onChange }: FactoryAttestationInput) {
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

export function FactoryGuidance() {
  const canReview = useCanWrite('master.review');
  const guidance = (
    <>
      {canReview ? (
        <p>有待审核的工厂名称时，可在别名审核中关联或新建代工厂。<Link to="/master?tab=aliases">去主数据审核别名</Link></p>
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
