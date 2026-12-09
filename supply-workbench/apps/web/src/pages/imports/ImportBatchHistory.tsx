import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { Alert, Button, Empty, Flex, Form, Select, Skeleton, Typography } from 'antd';
import { ImportBatchListItemSchema, listResponseSchema, type ImportBatchListItem } from '@sw/contracts';
import { IMPORT_STATUSES, TEMPLATE_IDS, importStatusLabel, templateIdLabel } from '@sw/domain';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { useCan } from '../../shared/actor.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { formatDateTime } from '../../shared/ui/format.js';
import { surfaceStyle } from '../../shared/ui/page.js';
import { SectionGroup, SectionRow } from '../../shared/ui/section.js';
import { fontSize, space, topBar } from '../../theme/tokens.js';
import { ImportDataSources } from './ImportDataSources.js';
import { ImportPagination } from './ImportPagination.js';
import { importDataSourceOf, importDataSourcesSearch } from './import-data-source-location.js';
import { ImportStatusTag } from './import-batch-banner.js';

const PAGE_SIZE = 10;
const schema = listResponseSchema(ImportBatchListItemSchema);
const templateOptions = [{ value: '', label: '全部模板' }, ...TEMPLATE_IDS.map((id) => ({ value: id, label: templateIdLabel(id) }))];
const statusOptions = [{ value: '', label: '全部状态' }, ...IMPORT_STATUSES.map((id) => ({ value: id, label: importStatusLabel(id) }))];
type Load =
  | { readonly kind: 'loading' }
  | { readonly kind: 'failed'; readonly query: string }
  | { readonly kind: 'ready'; readonly query: string; readonly items: readonly ImportBatchListItem[]; readonly total: number };

export function ImportBatchHistory() {
  const { search, state } = useLocation();
  const isAdmin = useCan('admin');
  const params = new URLSearchParams(search);
  const view = params.get('view');
  const canBrowseSources = isAdmin && [null, '', 'history'].includes(view);
  const dataSource = canBrowseSources && view === 'history' ? importDataSourceOf(params.get('dataSource')) : null;
  const sourceAction = canBrowseSources ? (
    <Link to={{ search: importDataSourcesSearch(search, dataSource === null ? 'overview' : null) }} state={state} className="import-entry-link">
      {dataSource === null ? '按来源查看' : '收起数据源'}
    </Link>
  ) : null;
  return (
    <SectionGroup title="导入批次历史" meta="按导入时间从新到旧" action={sourceAction}>
      {dataSource === null ? null : <ImportDataSources source={dataSource} />}
      <ImportHistoryList />
    </SectionGroup>
  );
}

function ImportHistoryList() {
  const [search, setSearch] = useSearchParams();
  const { state } = useLocation();
  const template = TEMPLATE_IDS.find((id) => id === search.get('template')) ?? '';
  const status = IMPORT_STATUSES.find((id) => id === search.get('status')) ?? '';
  const page = pageNumber(search.get('page'));
  const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
  if (template !== '') query.set('template', template);
  if (status !== '') query.set('status', status);
  const update = (patch: Record<string, string | null>) => setSearch(writeUrlState(search.toString(), patch), { state });
  const historySearch = search.toString();
  return (
    <>
      <search aria-label="导入批次历史筛选" style={{ ...surfaceStyle(), display: 'block', padding: space[2], marginBlockEnd: space[3] }}>
        <Flex wrap align="end" gap={space[1]}>
          <Form.Item label="筛选导入模板" htmlFor="history-template" colon={false} style={{ margin: 0 }}>
            <Select id="history-template" virtual={false} value={template} options={templateOptions} style={{ minWidth: 144 }}
              onChange={(value) => update({ template: value, page: null })}
            />
          </Form.Item>
          <Form.Item label="筛选批次状态" htmlFor="history-status" colon={false} style={{ margin: 0 }}>
            <Select id="history-status" virtual={false} value={status} options={statusOptions} style={{ minWidth: 112 }}
              onChange={(value) => update({ status: value, page: null })}
            />
          </Form.Item>
          {template === '' && status === '' ? null : <Button onClick={() => update({ template: null, status: null, page: null })}>清除筛选</Button>}
          <ProcurementCutoff />
        </Flex>
      </search>
      <HistoryResults key={`${template}/${status}`} query={query.toString()} historySearch={historySearch}
        page={page} onPage={(next) => update({ page: next === 1 ? null : String(next) })}
      />
    </>
  );
}

function HistoryResults(props: {
  readonly query: string;
  readonly historySearch: string;
  readonly page: number;
  readonly onPage: (value: number) => void;
}) {
  const [load, setLoad] = useState<Load>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const results = useRef<HTMLElement>(null);
  useDetailReturnFocus(load.kind === 'ready' && load.query === props.query);
  useEffect(() => {
    const controller = new AbortController();
    void apiGetWithSignal({ path: `/api/v1/imports?${props.query}`, schema, signal: controller.signal })
      .then(({ items, page }) => {
        if (!controller.signal.aborted) setLoad({ kind: 'ready', query: props.query, items, total: page.total });
      })
      .catch(() => { if (!controller.signal.aborted) setLoad({ kind: 'failed', query: props.query }); });
    return () => controller.abort();
  }, [props.query, attempt]);
  const isLoading = load.kind === 'loading' || load.query !== props.query;
  const recoverPage = (next: number) => {
    results.current?.focus({ preventScroll: true });
    props.onPage(next);
  };
  return (
    <>
      <section ref={results} tabIndex={-1} aria-label="导入批次历史结果" aria-busy={isLoading} style={{ ...surfaceStyle(), padding: space[2] }}>
        {isLoading ? <Skeleton active paragraph={{ rows: 2 }} /> : <HistoryRows load={load} historySearch={props.historySearch} page={props.page} onPage={recoverPage} onRetry={() => {
          setLoad({ kind: 'loading' });
          setAttempt((current) => current + 1);
        }} />}
      </section>
      <ImportPagination label="导入批次历史分页" page={props.page} pageSize={PAGE_SIZE} total={load.kind === 'ready' ? load.total : 0} onChange={props.onPage} />
    </>
  );
}

function HistoryRows({ load, historySearch, page, onPage, onRetry }: {
  readonly load: Exclude<Load, { readonly kind: 'loading' }>;
  readonly historySearch: string;
  readonly page: number;
  readonly onPage: (page: number) => void;
  readonly onRetry: () => void;
}) {
  if (load.kind === 'failed') return (
    <Alert type="error" title="导入批次历史没有读出来。" action={<Button onClick={onRetry}>重试</Button>} />
  );
  const recoveryPage = Math.max(1, Math.min(page - 1, Math.ceil(load.total / PAGE_SIZE)));
  return (
    <>
      <Typography.Text role="status" type="secondary" style={{ fontSize: fontSize.meta }}>共 {load.total} 个批次</Typography.Text>
      {load.items.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={load.total === 0 ? '没有符合条件的导入批次。' : '当前页没有导入批次。'}>
        {page > 1 ? <Button onClick={() => onPage(recoveryPage)}>返回第 {recoveryPage} 页</Button> : null}
      </Empty>
        : load.items.map((item) => <HistoryRow key={item.id} item={item} historySearch={historySearch} />)}
    </>
  );
}

function HistoryRow({ item, historySearch }: { readonly item: ImportBatchListItem; readonly historySearch: string }) {
  const { state } = useLocation();
  const created = formatDateTime(item.createdAt) ?? '—';
  const committed = formatDateTime(item.committedAt);
  const detailPath = `/imports/${encodeURIComponent(item.id)}`;
  const focus = useDetailFocusLink(detailPath);
  return (
    <SectionRow action={<ImportStatusTag status={item.status} />}>
      <Flex vertical gap={space[1]}>
        <Link {...focus} style={{ overflowWrap: 'anywhere', scrollMarginBlockStart: topBar + space[2] }}
          to={{ pathname: detailPath, search: historySearch }} state={{ ...state, ...focus.state }}>{item.originalName}</Link>
        <Typography.Text type="secondary" style={{ fontSize: fontSize.meta }}>
          {templateIdLabel(item.template)}
          {item.factoryParty === null ? '' : ` · ${item.factoryParty.displayName}`}
        </Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: fontSize.meta }}>
          导入于 {created}{committed === null ? '' : ` · 提交于 ${committed}`}
        </Typography.Text>
      </Flex>
    </SectionRow>
  );
}

function pageNumber(raw: string | null): number {
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : 1;
}
