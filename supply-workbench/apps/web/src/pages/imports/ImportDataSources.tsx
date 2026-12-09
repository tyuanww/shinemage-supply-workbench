import { useEffect, useState, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import { Button, Empty, Result, Skeleton } from 'antd';
import { DataSourcesResponseSchema, type DataSourceView } from '@sw/contracts';
import { templateIdLabel, type FirstRoundExcelTemplate, type ImportCoverage } from '@sw/domain';
import { apiErrorMessage, apiGetWithSignal } from '../../shared/api/client.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { formatDateTime } from '../../shared/ui/format.js';
import { surfaceStyle } from '../../shared/ui/page.js';
import { space } from '../../theme/tokens.js';
import { importDataSourcesSearch, type ImportDataSource } from './import-data-source-location.js';
import './import-data-sources.css';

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

export function ImportDataSources({ source }: { readonly source: ImportDataSource }) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useDetailReturnFocus(load.kind === 'ready', { matchesSourceLink: (link) => link.startsWith('import-data-source:') });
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

  return (
    <section aria-label="Excel 数据源" aria-busy={load.kind === 'loading'} style={{ ...surfaceStyle(), padding: space[2], marginBlockEnd: space[3] }}>
      {load.kind === 'loading' ? <Skeleton active paragraph={{ rows: 3 }} /> :
        load.kind === 'error' ? (
          <Result status="error" title="数据源没有读出来" subTitle={load.message} extra={<Button onClick={() => {
            setLoad({ kind: 'loading' });
            setAttempt((value) => value + 1);
          }}>重试</Button>} />
        ) : <DataSourceReadout source={source} sources={load.sources} />}
    </section>
  );
}

function DataSourceReadout({ source, sources }: { readonly source: ImportDataSource; readonly sources: readonly DataSourceView[] }) {
  const { search, state } = useLocation();
  const selected = sources.find(({ template }) => template === source) ?? sources[0];
  if (selected === undefined) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有可查看的 Excel 来源。" />;
  return (
    <div className="import-data-sources">
      <nav aria-label="Excel 来源">
        <ul className="import-data-source-links" role="list">
          {sources.map(({ template }) => (
            <li key={template}>
              <Link to={{ search: importDataSourcesSearch(search, template) }} state={state}
                aria-current={selected.template === template ? 'page' : undefined}>{templateIdLabel(template)}</Link>
            </li>
          ))}
        </ul>
      </nav>
      <dl className="import-data-source-fields" aria-label={templateIdLabel(selected.template)}>
        <SourceField label="业务范围">{sourceScope[selected.template]}</SourceField>
        <SourceField label="覆盖范围">{coverageOf(selected)}</SourceField>
        {selected.lastPublication === null ? <SourceField label="最近发布">尚未发布</SourceField> :
          <Publication source={selected.template} publication={selected.lastPublication} />}
      </dl>
    </div>
  );
}

function SourceField({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <><dt>{label}</dt><dd>{children}</dd></>;
}

function coverageOf({ template, lastPublication }: DataSourceView) {
  if (template === 'batch-confirmed-arrival-v1') return '仅更新已填写的确认日';
  return lastPublication === null ? '尚未有发布批次可核对' : coverageLabel[lastPublication.coverage];
}

function Publication({ source, publication }: {
  readonly source: FirstRoundExcelTemplate;
  readonly publication: NonNullable<DataSourceView['lastPublication']>;
}) {
  const { search, state } = useLocation();
  const detailPath = `/imports/${encodeURIComponent(publication.batchId)}`;
  const focus = useDetailFocusLink(detailPath, `import-data-source:${source}`);
  const { committedAt, reportDay, factoryName } = publication;
  return (
    <>
      <SourceField label="最近发布"><time dateTime={committedAt}>{formatDateTime(committedAt) ?? '时间无法识别'}</time></SourceField>
      {source === 'factory-progress-v1' ? (
        <>
          <SourceField label="最近一笔所属工厂">{factoryName ?? '工厂未记录'}</SourceField>
          <SourceField label="报表业务日">{reportDay === undefined ? '未登记' : <time dateTime={reportDay}>{reportDay}</time>}</SourceField>
        </>
      ) : null}
      <SourceField label="批次">
        <Link {...focus} to={{ pathname: detailPath, search }} state={{ ...state, ...focus.state }}>查看发布批次</Link>
      </SourceField>
    </>
  );
}
