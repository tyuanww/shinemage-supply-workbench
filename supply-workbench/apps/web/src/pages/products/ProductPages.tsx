import { PlusOutlined, SearchOutlined, UploadOutlined } from '@ant-design/icons';
import { useEffect, useId, useRef, useState } from 'react';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import {
  ProductListSchema,
  ProductOverviewSchema,
  type ProductList,
  type ProductOverview,
} from '@sw/contracts';
import { Button, Card, Empty, Flex, Form, Input, Pagination, Result, Skeleton, Typography } from 'antd';
import { apiGetWithSignal } from '../../shared/api/client.js';
import { isChannelVariant } from '../../features/product-archive/index.js';
import { useCan } from '../../shared/actor.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { PageHeader, surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { ContentTabs } from '../../shared/ui/view-switch.js';
import { fontSize, space, topBar } from '../../theme/tokens.js';
import { ProductDetailBody, productHeading } from './ProductDetailBody.js';
import { ProductVariantTag } from './product-cards.js';
import { catalogOriginPathOf, catalogProductPath, catalogViewOf, catalogViews, catalogViewSearch, productCatalogReturn, type CatalogView } from './product-catalog-url.js';
import { ProductEditDrawer } from './ProductEditDrawer.js';
import { ProductShowcase } from './product-showcase.js';
import { ProductShowcaseHero } from './product-showcase-hero.js';
import { ProductTable } from './product-table.js';
import { readProductEdit, resolveProductDetailDrawers, writeProductEdit, writeWorkbookBatch } from './product-edit-url.js';
import { ProductJourney, productNavigationState } from './product-journey.js';
import { productSection } from './product-section.js';

export { productCatalogReturn } from './product-catalog-url.js';

const detailCard = { ...surfaceStyle(), padding: space[3], minWidth: 0 };

type ProductListLoad =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: ProductList }
  | { readonly kind: 'error'; readonly message: string };

export function ProductListPage() {
  const [params, setParams] = useSearchParams();
  const results = useRef<HTMLElement>(null);
  const [revision, setRevision] = useState(0);
  const query = params.get('q')?.trim() ?? '';
  const page = productPageOf(params.get('page'));
  const view = catalogViewOf(params.get('view')).key;
  const { load, retry } = useProductCatalog({ query, page, revision });
  useDetailReturnFocus(load.kind === 'ready');
  const update = (patch: Record<string, string | null>) => setParams(writeUrlState(params.toString(), patch));
  const searchFor = (value: string) => update({ q: value.trim(), page: null });
  const focusResults = () => focusCatalogResults(results.current);
  const changePage = (number: number) => {
    focusResults();
    update({ page: number === 1 ? null : String(number) });
  };
  const panel = <>
    {view === 'showcase' && query === '' && page === 1 && load.kind === 'ready' && load.value.items.length > 0 &&
      <ProductShowcaseHero items={load.value.items} onBrowse={focusResults} />}
    <section className="dossier-catalog" ref={results} tabIndex={-1} aria-label="产品查询结果" style={{ scrollMarginTop: topBar + space[2] }}>
      <ProductCatalog query={query} page={page} view={view} load={load} onRetry={retry}
        onClear={() => searchFor('')} onPage={changePage} />
    </section>
  </>;
  return (
    <WorkbenchPage title="产品档案">
      <ContentTabs aria-label="产品档案视图" activeKey={view} destroyOnHidden animated={false}
        classNames={{ header: 'dossier-catalog-tabs-header', item: 'dossier-catalog-tab' }}
        items={catalogViews.map(({ key, label }) => ({ key, label, children: key === view ? panel : null }))}
        onChange={(key) => setParams(catalogViewSearch(params.toString(), catalogViewOf(key).key))}
        renderTabBar={(props, TabBar) => <>
          <TabBar {...props} />
          <div className="dossier-catalog-toolbar">
            <ProductSearch query={query} onSearch={searchFor} />
            <CatalogActions onCommitted={() => setRevision(value => value + 1)} />
          </div>
        </>} />
    </WorkbenchPage>
  );
}

function focusCatalogResults(results: HTMLElement | null) {
  results?.focus({ preventScroll: true });
  results?.scrollIntoView({ block: 'start' });
}

function CatalogActions({ onCommitted }: { readonly onCommitted: () => void }) {
  const canImport = useCan('imports.write');
  const canCreate = useCan('products.maintain');
  const [search, setSearch] = useSearchParams();
  const createFocus = useDetailFocusLink('/products/new');
  const setOpen = (isOpen: boolean) => setSearch(writeProductEdit({ search: search.toString(), isOpen }));
  const catalogSearch = writeUrlState(search.toString(), { drawer: null, workbookBatch: null });
  if (!canImport && !canCreate) return null;
  return <>
    <div className="dossier-catalog-actions">
      {canImport ? <Button className="dossier-catalog-import" icon={<UploadOutlined aria-hidden />} onClick={() => setOpen(true)}>Excel 批量导入</Button> : null}
      {canCreate ? <Link {...createFocus} className="dossier-create-product" to="/products/new" state={{ ...createFocus.state, catalogSearch }}>
        <PlusOutlined aria-hidden />新建产品
      </Link> : null}
    </div>
    {canImport ? <ProductEditDrawer product={null} isOpen={readProductEdit(search.toString())}
      batchId={search.get('workbookBatch')}
      setBatchId={batchId => setSearch(writeWorkbookBatch({ search: search.toString(), batchId }), { replace: true })}
      onClose={() => setOpen(false)} onCommitted={onCommitted}
      receiptDestination={productId => ({ to: catalogProductPath(productId), state: { catalogSearch } })} /> : null}
  </>;
}

function ProductSearch({ query, onSearch }: { readonly query: string; readonly onSearch: (value: string) => void }) {
  const id = useId();
  const [value, setValue] = useState(query);
  useEffect(() => { setValue(query); }, [query]);
  return (
    <search className="dossier-search" aria-label="产品档案查询">
      <Form.Item label="品名或条码" htmlFor={id} colon={false} style={{ margin: 0 }}>
        <Input.Search placeholder="输入品名、基础条码或完整条码" id={id} prefix={<SearchOutlined aria-hidden />}
          enterButton={<Button autoInsertSpace={false}>搜索</Button>} allowClear value={value}
          onChange={(event) => setValue(event.target.value)} onSearch={onSearch} />
      </Form.Item>
    </search>
  );
}

type CatalogProps = {
  readonly query: string;
  readonly page: number;
  readonly view: CatalogView;
  readonly onClear: () => void;
  readonly onPage: (page: number) => void;
};

function productPageOf(value: string | null): number {
  if (value === null || !/^[1-9]\d*$/.test(value)) return 1;
  const page = Number(value);
  return Number.isSafeInteger(page) ? page : 1;
}

function useProductCatalog({ query, page, revision }: Pick<CatalogProps, 'query' | 'page'> & { readonly revision: number }) {
  const [settled, setSettled] = useState<{ readonly request: string; readonly load: ProductListLoad } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const request = JSON.stringify([query, page, revision, attempt]);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ cover: 'packaging', owners: '1', filing: '1' });
    if (query !== '') params.set('q', query);
    if (page > 1) params.set('page', String(page));
    const path = `/api/v1/products?${params}`;
    void apiGetWithSignal({ path, schema: ProductListSchema, signal: controller.signal })
      .then((value) => { if (!controller.signal.aborted) setSettled({ request, load: { kind: 'ready', value } }); })
      .catch(() => { if (!controller.signal.aborted) setSettled({ request, load: { kind: 'error', message: '产品列表没有读出来。' } }); });
    return () => controller.abort();
  }, [query, page, request]);
  const load: ProductListLoad = settled?.request === request ? settled.load : { kind: 'loading' };
  return { load, retry: () => setAttempt(current => current + 1) };
}

function ProductCatalog({ load, onRetry, ...props }: CatalogProps & { readonly load: ProductListLoad; readonly onRetry: () => void }) {
  if (load.kind === 'loading') return <Skeleton active paragraph={{ rows: 6 }} />;
  if (load.kind === 'error') return <Result status="error" title={load.message} extra={<Button type="primary" onClick={onRetry}>重试</Button>} />;
  return <ProductCatalogResults {...props} list={load.value} />;
}

function ProductCatalogResults({ query, page, view, onClear, onPage, list }: CatalogProps & { readonly list: ProductList }) {
  const { items } = list;
  return (
    <Flex vertical gap={space[1]}>
      <div className="dossier-catalog-count">
        <Typography.Text type="secondary" role="status" style={{ fontSize: fontSize.meta }}>
          共 {list.page.total} 款产品{list.page.total > list.page.pageSize ? ` · 第 ${list.page.page} 页` : ''}
        </Typography.Text>
      </div>
      <div className="dossier-result-view">
        {items.length === 0 ? <Card size="small"><ProductCatalogEmpty query={query} page={page} onClear={onClear} onPage={onPage} /></Card>
          : view === 'showcase' ? <ProductShowcase items={items} exactBarcode={query} />
          : <div className="dossier-table-card workbench-surface">
          <ProductTable items={items} exactBarcode={query} />
        </div>}
      </div>
      {items.length === 0 || list.page.total <= list.page.pageSize ? null : <nav aria-label="产品档案分页">
        <Pagination size="small" current={list.page.page} pageSize={list.page.pageSize} total={list.page.total}
          showLessItems showSizeChanger={false} onChange={onPage} />
      </nav>}
    </Flex>
  );
}

function ProductCatalogEmpty({ query, page, onClear, onPage }: Pick<CatalogProps, 'query' | 'page' | 'onClear' | 'onPage'>) {
  const canReadImports = useCan('imports.read');
  if (page > 1) return <Empty description="该页没有产品"><Button onClick={() => onPage(1)}>返回第一页</Button></Empty>;
  if (query !== '') return <Empty description="没有符合条件的产品。"><Button onClick={onClear}>清除搜索</Button></Empty>;
  return <Empty description="还没有产品档案。">{canReadImports ? <Button href="/imports">去导入</Button> : null}</Empty>;
}

export function ProductDetailPage() {
  const { id = '' } = useParams();
  return <ProductDetail key={id} id={id} />;
}

function ProductDetail({ id }: { readonly id: string }) {
  const { pathname, state } = useLocation();
  const locationState = productNavigationState(state);
  const [routeSearch, setSearch] = useSearchParams();
  const canImport = useCan('imports.write');
  const search = resolveProductDetailDrawers(routeSearch, canImport);
  const resolvedSearch = search.toString();
  const shouldReplace = search !== routeSearch;
  useEffect(() => {
    if (shouldReplace) setSearch(resolvedSearch, { state, replace: true, preventScrollReset: true });
  }, [resolvedSearch, setSearch, shouldReplace, state]);
  const setParams = (next: Parameters<typeof setSearch>[0]) => setSearch(next, { state: locationState });
  const detail = useProductDetail(id);
  const { lastRead, hasOverviewError } = detail;
  const isHistory = productSection(search) === 'history';
  const overview = detail.overview ?? (isHistory ? lastRead : null);
  const setEdit = (isOpen: boolean) => setParams(writeProductEdit({ search: search.toString(), isOpen }));
  const canEdit = lastRead !== null && canImport;
  return (
    <section className="dossier-detail">
      <ProductDetailHeader overview={lastRead} detailPath={pathname} locationState={locationState} onEdit={canEdit ? () => setEdit(true) : null} />
      {hasOverviewError && <Result status="error" title="产品详情没有读出来。" extra={<Button type="primary" onClick={detail.reload}>重试</Button>} />}
      {overview !== null ? (
        <div className="dossier-detail-content" style={detailCard}>
          <ProductJourney><ProductDetailBody id={id} overview={overview} search={search} archiveRevision={detail.revision}
            onVersionRestored={detail.reload} patch={(patch) => setParams(writeUrlState(search.toString(), patch))} /></ProductJourney>
        </div>
      ) : hasOverviewError ? null : <Skeleton active paragraph={{ rows: 4 }} />}
      {canEdit ? <ProductEditDrawer product={lastRead} batchId={search.get('workbookBatch')}
        setBatchId={(batchId) => setSearch(writeWorkbookBatch({ search: search.toString(), batchId }), { state: locationState, replace: true })}
        onCommitted={detail.reload}
        receiptDestination={(productId) => ({
          to: productId === id ? { pathname, search: writeProductEdit({ search: search.toString(), isOpen: false }).toString() } :
            `/products/${encodeURIComponent(productId)}`,
          state: catalogReceiptState(locationState, pathname),
        })}
        isOpen={readProductEdit(search.toString())} onClose={() => setEdit(false)} /> : null}
    </section>
  );
}

function ProductDetailHeader({ overview, detailPath, locationState, onEdit }: {
  readonly overview: ProductOverview | null;
  readonly detailPath: string;
  readonly locationState: unknown;
  readonly onEdit: (() => void) | null;
}) {
  return <header className="dossier-detail-heading">
    <ProductCatalogReturn detailPath={detailPath} locationState={locationState} />
    <PageHeader title={productHeading(overview)} showIdentity action={onEdit === null ? null : <Button type="primary" icon={<UploadOutlined aria-hidden />} onClick={onEdit}>
      更新此产品
    </Button>} />
    {overview === null ? null : <ProductIdentity overview={overview} />}
  </header>;
}

function ProductIdentity({ overview }: { readonly overview: ProductOverview }) {
  const { barcodeRaw } = overview.product;
  return <div className="dossier-detail-identity">
    <ProductVariantTag isChannelVariant={isChannelVariant(barcodeRaw)} />
    <span>条码 <b>{barcodeRaw}</b></span>
  </div>;
}

function useProductDetail(id: string) {
  const [read, setRead] = useState<{ readonly overview: ProductOverview; readonly revision: number } | null>(null);
  const [hasOverviewError, setOverviewError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void apiGetWithSignal({ path: `/api/v1/products/${encodeURIComponent(id)}?owners=1`, schema: ProductOverviewSchema, signal: controller.signal })
      .then((overview) => { if (!controller.signal.aborted) setRead({ overview, revision }); })
      .catch(() => { if (!controller.signal.aborted) setOverviewError(true); });
    return () => controller.abort();
  }, [id, revision]);
  return {
    overview: read?.revision === revision ? read.overview : null,
    lastRead: read?.overview ?? null,
    hasOverviewError, revision,
    reload() { setOverviewError(false); setRevision(value => value + 1); },
  };
}

function ProductCatalogReturn({ detailPath, locationState }: { readonly detailPath: string; readonly locationState: unknown }) {
  return <Typography.Paragraph style={{ marginBlockEnd: space[1] }}><Link {...productCatalogReturn({ detailPath, locationState })}>返回产品档案</Link></Typography.Paragraph>;
}

function catalogReceiptState(state: unknown, pathname: string): unknown {
  if (state === null || typeof state !== 'object') return state;
  return { ...state, catalogOriginPath: catalogOriginPathOf(state) ?? pathname };
}
