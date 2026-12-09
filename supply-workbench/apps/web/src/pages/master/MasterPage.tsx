import { ProcurementCutoff } from '../../shared/ui/procurement-cutoff.js';
import { Alert, Button, Empty, Flex, Input, Result, Skeleton, Space, Table, Tag, Typography } from 'antd';
import { useEffect, useState, type ReactNode } from 'react';
import { useLocation, useParams, useSearchParams } from 'react-router';
import { MultiNameViewSchema, PartyAliasViewSchema, PartyDetailSchema, listResponseSchema, type ListResponse, type MultiNameView, type PartyAliasView, type PartyDetail } from '@sw/contracts';
import { apiErrorMessage, apiGet, apiGetWithSignal, apiSend } from '../../shared/api/client.js';
import { multiNameChoice, roleChoice } from '../../features/master-data/index.js';
import { useReviewQueue } from '../../features/shell/index.js';
import { writeUrlState } from '../../shared/hooks/url-state.js';
import { surfaceStyle, WorkbenchPage } from '../../shared/ui/page.js';
import { SectionGroup, SectionRow } from '../../shared/ui/section.js';
import { fontSize, space } from '../../theme/tokens.js';
import { AliasReviewDrawer, type AliasRoles } from './AliasReviewDrawer.js';
import { BatchReviewLinks } from './batch-review-links.js';
import { FactoryLinkTab } from './FactoryLinkTab.js';
import { factoryLinkScopeOf, masterTitle, reviewBatchId, type FactoryReviewScope, type MasterTabKey } from './master-tabs.js';
import { ReviewNavigation, useReviewType } from './ReviewNavigation.js';
import { OwnerMapTab } from './OwnerMapTab.js';
import { readPartyAliasDrawer, writePartyAliasDrawer } from './party-alias-drawer-url.js';
import './master-review.css';

type LoadState<T> =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly value: T }
  | { readonly kind: 'error'; readonly message: string };

export function MasterPage() {
  const { queue, refresh } = useReviewQueue();
  const [params] = useSearchParams();
  const tab = useReviewType(params, queue);
  const scope = factoryLinkScopeOf(params.get('scope'));
  const batchId = reviewBatchId(params, { tab, scope });
  return (
    <WorkbenchPage title={tab === null ? '关联待处理' : masterTitle(tab, scope)}>
      {batchId === null ? <ReviewNavigation tab={tab} scope={scope} /> : <BatchReviewLinks batchId={batchId} />}
      {tab === null ? <Skeleton active paragraph={{ rows: 3 }} /> : <ReviewContent
        tab={tab} scope={scope} batchId={batchId} aliasPage={params.get('aliasPage')} refresh={refresh} />}
    </WorkbenchPage>
  );
}

function ReviewContent({ tab, scope, batchId, aliasPage, refresh }: {
  readonly tab: MasterTabKey;
  readonly scope: FactoryReviewScope;
  readonly batchId: string | null;
  readonly aliasPage: string | null;
  readonly refresh: () => Promise<void>;
}) {
  const page = batchId === null ? 1 : reviewPageOf(aliasPage);
  const contents: Record<MasterTabKey, ReactNode> = {
    aliases: <AliasReviewQueue key={JSON.stringify([batchId, page])} batchId={batchId} page={page} refresh={refresh} />,
    multi: <MultiNameReview refresh={refresh} />,
    'owner-map': <OwnerMapTab />,
    'factory-link': <FactoryLinkTab scope={scope} batchId={batchId} refreshReviewQueue={refresh} />,
  };
  return contents[tab];
}

function reviewPageOf(value: string | null): number {
  const page = Number(value);
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

function AliasReviewQueue({ batchId, page, refresh }: { readonly batchId: string | null; readonly page: number; readonly refresh: () => Promise<void> }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const [state, setState] = useState<LoadState<ListResponse<PartyAliasView>>>({ kind: 'loading' });
  const [revision, setRevision] = useState(0);
  const reload = () => { setState({ kind: 'loading' }); setRevision((current) => current + 1); };
  useEffect(() => {
    const controller = new AbortController();
    void loadAliases({ batchId, page, signal: controller.signal, setState });
    return () => controller.abort();
  }, [batchId, page, revision]);
  const aliases = state.kind === 'ready' ? state.value.items : [];
  const openedAliasId = readPartyAliasDrawer(params.toString());
  const openedAlias = openedAliasId === null ? undefined : aliases.find((alias) => alias.id === openedAliasId);
  const update = (next: URLSearchParams) => setParams(next, { state: location.state });
  const setDrawer = (aliasId: string, isOpen: boolean) => update(writePartyAliasDrawer({ search: params.toString(), aliasId, isOpen }));
  const changePage = (next: number) => update(new URLSearchParams(writeUrlState(params.toString(), { aliasPage: next <= 1 ? null : String(next) })));
  const finish = (aliasId: string) => {
    const next = writePartyAliasDrawer({ search: params.toString(), aliasId, isOpen: false });
    next.delete('aliasPage');
    update(next);
    if (page === 1) reload();
  };
  return (
    <>
      <AliasReviewList state={state} scoped={batchId !== null} onRetry={reload} onPage={changePage} onOpen={(aliasId) => setDrawer(aliasId, true)} />
      {openedAlias === undefined ? null : <ActiveAliasDrawer key={openedAlias.id} alias={openedAlias} open refresh={refresh}
        onDone={() => finish(openedAlias.id)} onClose={() => setDrawer(openedAlias.id, false)} />}
    </>
  );
}

function AliasReviewList(props: {
  readonly state: LoadState<ListResponse<PartyAliasView>>;
  readonly scoped: boolean;
  readonly onRetry: () => void;
  readonly onPage: (page: number) => void;
  readonly onOpen: (aliasId: string) => void;
}) {
  if (props.state.kind === 'loading') return <Skeleton active paragraph={{ rows: 3 }} />;
  if (props.state.kind === 'error') return <Result status="error" title="待审核别名没有读出来。" subTitle={props.state.message} extra={<Button type="primary" onClick={props.onRetry}>重试</Button>} />;
  const { items, page } = props.state.value;
  return (
    <SectionGroup title={props.scoped ? '本批可追溯的待审别名' : '待审核别名'} action={<ProcurementCutoff />} meta={reviewCount(props.state.value)}>
      {page.total === 0 ? <Empty description={props.scoped ? '本批没有可追溯的待审别名。' : '没有待审核的别名。下一步：去导入总表。'}>
        {props.scoped ? null : <Button href="/imports">去导入</Button>}
      </Empty> : items.length === 0 ? <Empty description="这一页没有待审核别名。">
        <Button onClick={() => props.onPage(1)}>返回第一页</Button>
      </Empty> : <Table<PartyAliasView>
        style={surfaceStyle()} size="small" rowKey="id" dataSource={items}
        pagination={props.scoped && page.total > page.pageSize
          ? { current: page.page, pageSize: page.pageSize, total: page.total, showSizeChanger: false, onChange: props.onPage }
          : false}
        columns={[
          { title: '来源原名', dataIndex: 'rawName', key: 'name', rowScope: 'row', render: (name: string) => <Typography.Text strong style={{ overflowWrap: 'anywhere' }}>{name}</Typography.Text> },
          { title: '次数', dataIndex: 'seenCount', key: 'count', align: 'right', width: 60 },
          { title: '操作', key: 'action', width: 76, render: (_, alias) => <Button size="small" aria-label={`审核 ${alias.rawName}`} onClick={() => props.onOpen(alias.id)}>审核</Button> },
        ]}
      />}
    </SectionGroup>
  );
}

function reviewCount({ items, page }: ListResponse<unknown>) {
  return items.length === page.total ? `共 ${page.total} 条` : `显示 ${items.length} 条 · 共 ${page.total} 条`;
}

function ActiveAliasDrawer(props: {
  readonly alias: PartyAliasView;
  readonly open: boolean;
  readonly refresh: () => Promise<void>;
  readonly onDone: () => void;
  readonly onClose: () => void;
}) {
  const [roles, setRoles] = useState<AliasRoles>({ isSupplier: true, isFactory: false });
  const [partyId, setPartyId] = useState('');
  const [isConfirmed, setConfirmed] = useState(false);
  const [error, setError] = useState('');
  const [isSubmitting, setSubmitting] = useState(false);
  return (
    <AliasReviewDrawer
      alias={props.alias}
      open={props.open}
      partyId={partyId}
      roles={roles}
      confirmed={isConfirmed}
      isSubmitting={isSubmitting}
      error={error}
      onParty={(value) => { setPartyId(value); setConfirmed(false); setError(''); }}
      onRoles={(value) => { setRoles(value); setError(''); }}
      onConfirm={() => setConfirmed(true)}
      onSubmit={() => {
        const selectedRoles = roleChoice(roles);
        setSubmitting(true);
        setError('');
        void approveAlias({ alias: props.alias, partyId, roles: selectedRoles, confirmed: isConfirmed, refresh: props.refresh, onDone: props.onDone, setMessage: setError }).finally(() => setSubmitting(false));
      }}
      onClose={props.onClose}
    />
  );
}

async function loadAliases({ batchId, page, signal, setState }: {
  readonly batchId: string | null;
  readonly page: number;
  readonly signal: AbortSignal;
  readonly setState: (state: LoadState<ListResponse<PartyAliasView>>) => void;
}) {
  const query = new URLSearchParams({ status: 'pending', pageSize: '200' });
  if (batchId !== null) {
    query.set('importBatchId', batchId);
    query.set('page', String(page));
  }
  try {
    const listed = await apiGetWithSignal({ path: `/api/v1/master/aliases?${query}`, schema: listResponseSchema(PartyAliasViewSchema), signal });
    if (!signal.aborted) setState({ kind: 'ready', value: listed });
  } catch {
    if (!signal.aborted) setState({ kind: 'error', message: '待审核别名没有读出来。' });
  }
}

export async function approveAlias(input: { readonly alias: PartyAliasView; readonly partyId: string; readonly roles: { readonly isSupplier: boolean; readonly isFactory: boolean } | null; readonly confirmed: boolean; readonly refresh: () => Promise<void>; readonly onDone: () => void; readonly setMessage: (message: string) => void }) {
  const body = input.partyId === ''
    ? { createParty: { displayName: input.alias.rawName, isSupplier: input.roles?.isSupplier === true, isFactory: input.roles?.isFactory === true } }
    : { partyId: input.partyId, ...(input.confirmed ? { confirmForbiddenPair: true } : {}) };
  try {
    await apiSend({ path: `/api/v1/master/aliases/${encodeURIComponent(input.alias.id)}/approve`, method: 'POST', body, schema: PartyAliasViewSchema });
    await input.refresh();
  } catch {
    input.setMessage(`${input.alias.rawName} 没有通过。`);
    return;
  }
  input.setMessage('');
  input.onDone();
}

function MultiNameReview({ refresh }: { readonly refresh: () => Promise<void> }) {
  const [message, setMessage] = useState('');
  const [state, setState] = useState<LoadState<ListResponse<MultiNameView>>>({ kind: 'loading' });
  const [names, setNames] = useState<Readonly<Record<string, string>>>({});
  const [pending, setPending] = useState<string | null>(null);
  const load = () => { setState({ kind: 'loading' }); void loadMultiName(setState); };
  useEffect(() => { load(); }, []);
  if (state.kind === 'loading') return <Skeleton active paragraph={{ rows: 3 }} />;
  if (state.kind === 'error') return <Result status="error" title="一号多名没有读出来。" subTitle={state.message} extra={<Button type="primary" onClick={load}>重试</Button>} />;
  if (state.value.items.length === 0) return <SectionGroup title="一号多名" action={<ProcurementCutoff />} meta={reviewCount(state.value)}>
    <Empty description="没有一号多名记录。下一步：去导入总表。"><Button href="/imports">去导入</Button></Empty>
  </SectionGroup>;
  return (
    <SectionGroup title="一号多名" action={<ProcurementCutoff />} meta={reviewCount(state.value)}>
      {message === '' ? null : <Alert type="error" showIcon title={message} />}
      <div style={{ ...surfaceStyle(), paddingInline: space[3] }}>{state.value.items.map((row) => {
        const isRowPending = pending === row.codeId;
        return <SectionRow key={row.codeId} action={<Space wrap>
          <Button loading={isRowPending} disabled={pending !== null || (names[row.codeId] ?? '').trim() === ''} onClick={() => {
            setPending(row.codeId);
            void resolveName({ codeId: row.codeId, body: multiNameChoice('same_item', names[row.codeId] ?? ''), refresh, setRows: (rows) => setState({ kind: 'ready', value: rows }) }).catch((error: unknown) => { report(setMessage, error); }).finally(() => setPending(null));
          }}>当成同一物料</Button>
          <Button loading={isRowPending} disabled={pending !== null} onClick={() => {
            setPending(row.codeId);
            void resolveName({ codeId: row.codeId, body: multiNameChoice('shared_code', ''), refresh, setRows: (rows) => setState({ kind: 'ready', value: rows }) }).catch((error: unknown) => { report(setMessage, error); }).finally(() => setPending(null));
          }}>共用编码</Button>
        </Space>}>
          <Space orientation="vertical" size={4}>
            <Typography.Text strong>{row.codeRaw}</Typography.Text>
            <Flex wrap gap={4}>{row.names.map((item) => <Tag key={item.nameRaw} style={{ whiteSpace: 'normal', overflowWrap: 'anywhere', marginInlineEnd: 0 }}>{item.nameRaw}</Tag>)}</Flex>
            <Input aria-label={`统一名称 ${row.codeRaw}`} value={names[row.codeId] ?? ''} onChange={(event) => setNames((current) => ({ ...current, [row.codeId]: event.target.value }))} placeholder="统一名称" style={{ width: 'min(200px, 100%)' }} />
          </Space>
        </SectionRow>;
      })}</div>
    </SectionGroup>
  );
}

async function loadMultiName(setState: (state: LoadState<ListResponse<MultiNameView>>) => void): Promise<void> {
  try {
    const listed = await apiGet('/api/v1/master/multi-name', listResponseSchema(MultiNameViewSchema));
    setState({ kind: 'ready', value: listed });
  } catch {
    setState({ kind: 'error', message: '一号多名没有读出来。' });
  }
}

async function resolveName(input: { readonly codeId: string; readonly body: { readonly mode: 'same_item'; readonly displayName: string } | { readonly mode: 'shared_code' }; readonly refresh: () => Promise<void>; readonly setRows: (rows: ListResponse<MultiNameView>) => void }) {
  await apiSend({ path: `/api/v1/master/multi-name/${encodeURIComponent(input.codeId)}/resolve`, method: 'POST', body: input.body, schema: MultiNameViewSchema });
  await input.refresh();
  const listed = await apiGet('/api/v1/master/multi-name', listResponseSchema(MultiNameViewSchema));
  input.setRows(listed);
}

function report(setMessage: (message: string) => void, error: unknown): void {
  setMessage(apiErrorMessage(error) ?? '操作没有完成，请稍后重试。');
}

export function PartyPage() {
  const params = useParams();
  const [detail, setDetail] = useState<PartyDetail | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading');
  const load = () => {
    if (params.id === undefined) {
      setLoadState('error');
      return;
    }
    setLoadState('loading');
    void apiGet(`/api/v1/parties/${encodeURIComponent(params.id)}`, PartyDetailSchema)
      .then((value) => { setDetail(value); setLoadState('ready'); })
      .catch(() => { setDetail(null); setLoadState('error'); });
  };
  useEffect(() => { load(); }, [params.id]);
  if (loadState === 'loading') return <WorkbenchPage title="主体"><Skeleton active paragraph={{ rows: 6 }} /></WorkbenchPage>;
  if (loadState === 'error' || detail === null) return <WorkbenchPage title="主体"><Result status="error" title="主体详情没有读出来" extra={<Button type="primary" onClick={load}>重试</Button>} /></WorkbenchPage>;
  const partyName = detail.party.displayName;
  return (
    <WorkbenchPage title={`主体 ${partyName}`} showIdentity action={<PartyOrderLinks partyId={detail.party.id} />}>
      <div className="party-detail-sections">
        <SectionGroup title="别名"><PartyAliases detail={detail} /></SectionGroup>
        <SectionGroup title="指标"><PartyKpis detail={detail} /></SectionGroup>
      </div>
    </WorkbenchPage>
  );
}

function PartyOrderLinks({ partyId }: { readonly partyId: string }) {
  const supplierOrders = new URLSearchParams({ lane: 'all', supplierPartyId: partyId });
  const factoryOrders = new URLSearchParams({ lane: 'all', factoryPartyId: partyId });
  return (
    <Flex gap={space[1]} wrap>
      <Button href={`/lines?${supplierOrders}`}>查看供应商订单</Button>
      <Button href={`/lines?${factoryOrders}`}>查看代工厂相关订单</Button>
    </Flex>
  );
}

function PartyAliases({ detail }: { readonly detail: PartyDetail }) {
  if (detail.aliases.length === 0) return <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无别名" />;
  return <Flex component="ul" wrap gap={space[1]} role="list" style={{ ...surfaceStyle(), margin: 0, padding: space[3], listStyle: 'none' }}>
    {detail.aliases.map((alias) => <li key={alias.id} style={{ minWidth: 0 }}>
      <Tag style={{ marginInlineEnd: 0, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>{alias.rawName}</Tag>
    </li>)}
  </Flex>;
}

function PartyKpis({ detail }: { readonly detail: PartyDetail }) {
  const due = detail.kpis.dueBatches.n;
  const onTime = detail.kpis.onTime.n;
  const { from, to } = detail.kpiWindow;
  return <div style={{ ...surfaceStyle(), padding: space[3] }}>
    <Typography.Text id="kpis">应到 <strong>{due}</strong> · 准时样本 <strong>{onTime}</strong> · <Typography.Text type="secondary" style={{ fontSize: fontSize.meta }}>近一个月 {from} 至 {to}</Typography.Text></Typography.Text>
  </div>;
}
