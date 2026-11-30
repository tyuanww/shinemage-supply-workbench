import { useEffect, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Button, Empty, Result, Skeleton, Typography } from 'antd';
import { DataSourcesResponseSchema, type DataSourceView } from '@sw/contracts';
import { templateIdLabel, type FirstRoundExcelTemplate, type ImportCoverage } from '@sw/domain';
import { apiErrorMessage, apiGetWithSignal } from '../../shared/api/client.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { formatDateTime } from '../../shared/ui/format.js';
import { SettingsGroup } from './settings-ui.js';
import './settings-data-sources.css';

const sourceScope = {
  'po-master-v1': '采购订单行及其成品、物料关联',
  'factory-progress-v1': '按代工厂导入进度快照',
  'batch-confirmed-arrival-v1': '导出表中可匹配的要货批次',
} satisfies Record<FirstRoundExcelTemplate, string>;

const coverageLabel = {
  full_snapshot: '完整快照',
  partial: '部分导入，仅覆盖原表中出现的记录',
} satisfies Record<ImportCoverage, string>;

type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly sources: readonly DataSourceView[] }
  | { readonly kind: 'error'; readonly message: string };

export function DataSourcesPanel() {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useDetailReturnFocus(load.kind === 'ready');
  useEffect(() => {
    const controller = new AbortController();
    void apiGetWithSignal({ path: '/api/v1/settings/data-sources', schema: DataSourcesResponseSchema, signal: controller.signal })
      .then(({ sources }) => {
        if (!controller.signal.aborted) setLoad({ kind: 'ready', sources });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setLoad({ kind: 'error', message: apiErrorMessage(error) ?? '检查网络后再试。' });
      });
    return () => controller.abort();
  }, [attempt]);
  if (load.kind === 'loading') return <div aria-busy="true"><Skeleton active paragraph={{ rows: 5 }} /></div>;
  if (load.kind === 'error') return (
    <Result status="error" title="数据源没有读出来" subTitle={load.message} extra={<Button onClick={() => {
      setLoad({ kind: 'loading' });
      setAttempt((value) => value + 1);
    }}>重试</Button>} />
  );
  return <DataSourceReadout sources={load.sources} />;
}

function DataSourceReadout({ sources }: { readonly sources: readonly DataSourceView[] }) {
  const [params] = useSearchParams();
  const search = params.toString();
  const selected = sources.find(({ template }) => template === params.get('source')) ?? sources[0];
  if (selected === undefined) return (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可查看的 Excel 来源。">
      <Link to="/imports">查看接入记录</Link>
    </Empty>
  );
  return (
    <div className="settings-data-sources">
      <SourceLinks sources={sources} active={selected.template} search={search} />
      <div className="settings-source-detail">
        <Typography.Title level={2} className="settings-source-name">{templateIdLabel(selected.template)}</Typography.Title>
        <SettingsGroup title="基本信息" headingLevel={3}>
          <dl className="settings-source-fields">
            <SourceField label="接入方式">手动上传 Excel</SourceField>
            <SourceField label="业务范围">{sourceScope[selected.template]}</SourceField>
            <SourceField label="负责人">待业务签收</SourceField>
          </dl>
        </SettingsGroup>
        <SettingsGroup title="模板与覆盖" headingLevel={3}>
          <dl className="settings-source-fields">
            <SourceField label="模板编号">{selected.template}</SourceField>
            <SourceField label="覆盖">{coverageOf(selected)}</SourceField>
          </dl>
        </SettingsGroup>
        <SettingsGroup title="最近发布" headingLevel={3}>
          <Publication source={selected} />
        </SettingsGroup>
      </div>
    </div>
  );
}

function SourceLinks({ sources, active, search }: {
  readonly sources: readonly DataSourceView[];
  readonly active: FirstRoundExcelTemplate;
  readonly search: string;
}) {
  return (
    <nav aria-label="首轮 Excel 来源">
      <SettingsGroup title="首轮 Excel 来源">
        <ul className="settings-source-links" role="list">
          {sources.map(({ template }) => (
            <li key={template}>
              <Link to={{ search: writeUrlState(search, { source: template }) }}
                aria-current={active === template ? 'page' : undefined}>{templateIdLabel(template)}</Link>
            </li>
          ))}
        </ul>
      </SettingsGroup>
    </nav>
  );
}

function SourceField({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

function coverageOf({ template, lastPublication }: DataSourceView) {
  if (template === 'batch-confirmed-arrival-v1') return '仅更新已填写的确认日';
  return lastPublication === null ? '尚未有发布批次可核对' : coverageLabel[lastPublication.coverage];
}

function Publication({ source: { template, lastPublication } }: { readonly source: DataSourceView }) {
  const detailPath = lastPublication === null ? '/imports' : `/imports/${encodeURIComponent(lastPublication.batchId)}`;
  const focus = useDetailFocusLink(detailPath);
  if (lastPublication === null) return (
    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该来源还没有成功发布。">
      <Link to={{ pathname: '/imports', search: writeUrlState('', { template }) }}>查看接入记录</Link>
    </Empty>
  );
  const { reportDay } = lastPublication;
  return (
    <dl className="settings-source-fields">
      <SourceField label="发布于"><time dateTime={lastPublication.committedAt}>{formatDateTime(lastPublication.committedAt) ?? '时间无法识别'}</time></SourceField>
      {template === 'factory-progress-v1' ? (
        <>
          <SourceField label="最近一笔所属工厂">{lastPublication.factoryName ?? '工厂未记录'}</SourceField>
          <SourceField label="报表业务日">
            {reportDay === undefined ? '未登记' : <time dateTime={reportDay}>{reportDay}</time>}
          </SourceField>
        </>
      ) : null}
      <SourceField label="批次"><Link {...focus} to={detailPath}>查看发布批次</Link></SourceField>
    </dl>
  );
}
