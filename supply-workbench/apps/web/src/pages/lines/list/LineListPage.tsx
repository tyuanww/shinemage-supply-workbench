import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createSearchParams, Link, useLocation } from 'react-router';
import { Button, Result, Skeleton } from 'antd';
import { importBatchOf, loadViews, orderLensOf, presetViews, readDesk, switchOrderLens, useFollowUpSearch, type OrderLens } from '../../../features/follow-up/index.js';
import { importFollowUpCandidate, ImportReturnTemplateContext, useImportReturnTemplate, useImportReturnTemplateContext } from '../../../features/imports/index.js';
import { useShellViewport } from '../../../features/shell/index.js';
import { WorkbenchPage } from '../../../shared/ui/page.js';
import { useDetailFocusLink, useDetailReturnFocus } from '../../../shared/hooks/detail-return-focus.js';
import { ViewSwitch } from '../../../shared/ui/view-switch.js';
import { DeliveryOrders } from '../../progress/DeliveryOrders.js';
import { space, topBar } from '../../../theme/tokens.js';
import { useCan } from '../../../shared/actor.js';
import { importFollowUpReturn, readImportBatchOriginState } from '../../imports/import-source.js';
import { useConfirmedArrivalReturnSelection } from '../../imports/dedicated-import.js';
import { OWNER_MAP_IMPORT_PATH, ownerMapDeparture, useOwnerMapReturnSelection } from '../../imports/owner-map-return.js';
import { LineAlerts, LineBulkBar } from './actions.js';
import { loadDeskOwners } from './owners.js';
import { useDeskLoad } from './use-desk-load.js';
import { LineViewBar, readDensity, readHiddenColumns, type Density, type SavedView } from './view-bar.js';
import { LineResultSummary } from './line-summary.js';
import { LineFilters } from './line-filters.js';
import { useDeskScrollRestore } from './desk-scroll.js';
import { lineDeskPreviewOpenState, useLineDeskReturnFocus } from './desk-return-focus.js';
import { readFollowUpPreview, writeFollowUpPreview } from './follow-up-preview-url.js';
import { ArrivalDesk } from './arrival-desk.js';
import { FollowUpPreviewDrawer } from './FollowUpPreviewDrawer.js';
import { LineTable } from './line-table.js';
import { PartyPreviewDrawer } from './PartyPreviewDrawer.js';
import { closePartyPreview, openPartyPreview, readPartyPreview } from './party-preview.js';
import './line-desk.css';

export { LineTable, type LineTableProps } from './line-table.js';

type SearchSetter = ReturnType<typeof useFollowUpSearch>[1];
type Desk = ReturnType<typeof readDesk>;
type ResultsRef = RefObject<HTMLDivElement | null>;

export function LineListPage() {
  const [params, setParams] = useFollowUpSearch();
  const { state } = useLocation();
  const canReadImports = useCan('imports.read');
  const hasImportBatch = importBatchOf(params) !== undefined;
  const lens = orderLensOf(params);
  const template = useImportReturnTemplate(params, canReadImports);
  const back = canReadImports ? importFollowUpReturn({ params, state, template }) : null;
  return <WorkbenchPage title="跟进中心" browserTitle={lens === 'delivery' ? '按店铺交付' : '订单查询'}
    action={back === null ? null : <Link to={back.to} state={back.state}>{back.label}</Link>}>
    {hasImportBatch ? null : <div style={{ marginBottom: space[1] }}>
      <ViewSwitch<OrderLens> aria-label="订单查法" value={lens}
        options={[{ value: 'query', label: '订单查询' }, { value: 'delivery', label: '按店铺交付' }]}
        onChange={(value) => setParams(switchOrderLens(params, value))} />
    </div>}
    <ImportReturnTemplateContext value={template}>
      {lens === 'delivery' ? <DeliveryOrders /> : <OrderQuery />}
    </ImportReturnTemplateContext>
  </WorkbenchPage>;
}

function OrderQuery() {
  const { search, setParams, preview } = useOrderQuerySearch();
  const isPhone = useShellViewport().band === 'phone';
  const results = useRef<HTMLDivElement>(null);
  const { users, isOwnerVisible, userId } = useDeskOwners();
  const [buyerId, setBuyerId] = useState('');
  const [skips, setSkips] = useState<readonly string[]>([]);
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  const [now] = useState(() => new Date());
  const desk = readDesk(search);
  const party = readPartyPreview(search);
  const { density, hiddenKeys } = displayPrefs(search);
  const request = { query: desk.requestQuery, reload };
  const load = useDeskLoad(request);
  const { picked, setPicked } = useDeskSelection(request, load);
  const refresh = () => setReload((value) => value + 1);
  const isTemplateSettled = useImportReturnTemplateContext() !== undefined;
  const { notice, onAfterPreviewClose } = useLineDeskReturnFocus({ results, preview, load, isTemplateSettled });
  return (
    <>
      <LineFilters search={search} desk={desk} setParams={setParams} isPhone={isPhone}
        deskActions={<><ArrivalDesk search={search} setParams={setParams} userId={userId} onMutated={refresh} />
          <OwnerMapImportLink picked={picked} /></>}
        onResults={() => results.current?.focus()}
      />
      <LineAlerts skips={skips} setSkips={setSkips} message={message} />
      <DeskResults results={results} reload={reload} load={load} desk={desk} searched={search} setParams={setParams} picked={picked} setPicked={setPicked}
        density={density} hiddenKeys={hiddenKeys} notice={notice} onRetry={refresh} now={now}
      >{(summary) => <LineResultBar search={search} desk={desk} setParams={setParams} views={viewChoices(userId)} userId={userId} setMessage={setMessage}
        picked={load.kind === 'ready' ? picked : []} users={users} isOwnerVisible={isOwnerVisible} buyerId={buyerId} setBuyerId={setBuyerId}
        onReload={refresh} setSkips={setSkips} density={density} hiddenKeys={hiddenKeys} summary={summary}
      />}</DeskResults>
      <LinePreviews preview={preview} party={party} search={search} setParams={setParams} onAfterPreviewClose={onAfterPreviewClose} />
    </>
  );
}

function useOrderQuerySearch() {
  const [params, updateParams] = useFollowUpSearch();
  const { state } = useLocation();
  const search = params.toString();
  const preview = readFollowUpPreview(search);
  const importOrigin = importFollowUpCandidate(params) === null ? undefined : readImportBatchOriginState(state);
  const setParams: SearchSetter = (next, options) => {
    const nextParams = createSearchParams(typeof next === 'function' ? next(params) : next);
    const origin = preview === null ? lineDeskPreviewOpenState(nextParams) : undefined;
    const nextState = importOrigin === undefined && origin === undefined ? options?.state : { ...importOrigin, ...origin };
    updateParams(nextParams, { ...options, state: nextState });
  };
  return { search, setParams, preview };
}

function useDeskOwners() {
  const [users, setUsers] = useState<readonly { readonly id: string; readonly name: string }[]>([]);
  const [isOwnerVisible, setOwnerVisible] = useState(false);
  const [userId, setUserId] = useState('');
  useEffect(() => { void loadDeskOwners({ setUsers, setUserId, setOwnerVisible }); }, []);
  return { users, isOwnerVisible, userId };
}

function OwnerMapImportLink({ picked }: { readonly picked: readonly string[] }) {
  const canAssign = useCan('lines.write');
  const here = useLocation();
  const focus = useDetailFocusLink(OWNER_MAP_IMPORT_PATH);
  useDetailReturnFocus(canAssign, { sourcePath: OWNER_MAP_IMPORT_PATH });
  if (!canAssign) return null;
  return <Link {...focus} to={OWNER_MAP_IMPORT_PATH} className="line-desk-secondary-action"
    state={{ ...focus.state, ...ownerMapDeparture(here, picked) }}>导入负责人映射</Link>;
}

function useDeskSelection(request: Parameters<typeof useDeskLoad>[0], load: ReturnType<typeof useDeskLoad>) {
  const confirmedArrivalPicked = useConfirmedArrivalReturnSelection();
  const ownerMapPicked = useOwnerMapReturnSelection();
  const restored = confirmedArrivalPicked ?? ownerMapPicked;
  const [selection, setSelection] = useState<typeof request & { readonly picked: readonly string[] }>(() => ({ ...request, picked: restored }));
  const isCurrent = selection.query === request.query && selection.reload === request.reload;
  if (!isCurrent) setSelection({ ...request, picked: [] });
  const visible = load.kind === 'ready' ? new Set(load.rows.map(({ id }) => id)) : null;
  return {
    picked: isCurrent ? selection.picked.filter(id => visible === null || visible.has(id)) : [],
    setPicked: (picked: readonly string[]) => setSelection({ ...request, picked }),
  };
}

function LinePreviews(props: {
  readonly preview: ReturnType<typeof readFollowUpPreview>;
  readonly party: ReturnType<typeof readPartyPreview>;
  readonly search: string;
  readonly setParams: SearchSetter;
  readonly onAfterPreviewClose: () => void;
}) {
  const [lastPreview, setLastPreview] = useState(props.preview);
  if (props.preview !== null && props.preview.lineId !== lastPreview?.lineId) setLastPreview(props.preview);
  const shownPreview = props.preview ?? lastPreview;
  return (
    <>
      {shownPreview === null ? null : <FollowUpPreviewDrawer
        key={shownPreview.lineId}
        lineId={shownPreview.lineId}
        search={shownPreview.preservedSearch}
        isOpen={props.preview !== null}
        onClose={() => keepPlace(props.setParams, writeFollowUpPreview({ search: props.search, session: null }))}
        onAfterClose={() => {
          if (props.preview !== null) return;
          setLastPreview(null);
          props.onAfterPreviewClose();
        }}
      />}
      {partyDrawer({ party: props.party, search: props.search, setParams: props.setParams })}
    </>
  );
}

function displayPrefs(search: string): { readonly density: Density; readonly hiddenKeys: readonly string[] } {
  return { density: readDensity(search), hiddenKeys: readHiddenColumns(search) };
}

function viewChoices(userId: string): readonly SavedView[] {
  if (userId === '') return presetViews();
  return [...presetViews(), ...loadViews(window.localStorage, userId)];
}

function DeskResults({ results, reload, children, notice, ...body }: Parameters<typeof DeskBody>[0] & {
  readonly results: ResultsRef;
  readonly reload: number;
  readonly children: Parameters<typeof LineResultSummary>[0]['children'];
  readonly notice: string | undefined;
}) {
  return <div ref={results} id="line-search-results" role="region" aria-label="订单查询结果" tabIndex={-1}
    className="line-desk-surface line-desk-results" style={{ scrollMarginTop: topBar + space[1] }}>
    <h2 className="line-desk-result-heading">订单清单</h2>
    <LineResultSummary query={body.desk.requestQuery} reload={reload} total={body.load.kind === 'ready' ? body.load.total : null}>
      {children}
    </LineResultSummary>
    <div role="status">{notice === undefined ? null : <p className="line-desk-return-notice">{notice}</p>}</div>
    <div className="line-desk-results-body"><DeskBody {...body} /></div>
  </div>;
}

type DeskBodyProps = {
  readonly load: ReturnType<typeof useDeskLoad>;
  readonly desk: Desk;
  readonly searched: string;
  readonly setParams: SearchSetter;
  readonly picked: readonly string[];
  readonly setPicked: (ids: readonly string[]) => void;
  readonly density: Density;
  readonly hiddenKeys: readonly string[];
  readonly onRetry: () => void;
  readonly now: Date;
};

function DeskBody(props: DeskBodyProps) {
  useDeskScrollRestore({ isReady: props.load.kind === 'ready', layoutKey: props.load.kind === 'ready' ? props.load.rows.length : 0 });
  if (props.load.kind === 'failed') return <DeskError message={props.load.message} onRetry={props.onRetry} />;
  const isUpdating = props.load.kind === 'pending';
  const page = isUpdating ? props.load.previous : props.load;
  if (page === null) return <>
    <p role="status">正在读取订单行…</p>
    <Skeleton active paragraph={{ rows: 10 }} />
  </>;
  const displayedDesk = isUpdating ? readDesk(page.query) : props.desk;
  return <>
    {isUpdating ? <p role="status" className="line-desk-loading-status">正在更新订单行…</p> : null}
    <div aria-busy={isUpdating}>
      <div inert={isUpdating}>
        <LineTable
          columns={displayedDesk.columns}
          rows={page.rows}
          picked={props.picked}
          setPicked={props.setPicked}
          page={displayedDesk.page}
          pageSize={displayedDesk.pageSize}
          total={page.total}
          isUpdating={isUpdating}
          search={props.searched}
          setParams={props.setParams}
          density={props.density}
          hiddenKeys={props.hiddenKeys}
          now={props.now}
          onOpenParty={(opened) => keepPlace(props.setParams, openPartyPreview({ search: props.searched, opened }))}
        />
      </div>
    </div>
  </>;
}

function DeskError({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return (
    <Result
      status="error"
      title="订单行没有读出来"
      subTitle={<span role="alert">{message}</span>}
      extra={[
        <Button key="retry" autoInsertSpace={false} type="primary" onClick={onRetry}>重试</Button>,
        <Button key="back" onClick={() => window.history.back()}>返回</Button>,
      ]}
    />
  );
}

function LineResultBar(props: {
  readonly search: string;
  readonly desk: Desk;
  readonly setParams: SearchSetter;
  readonly views: readonly SavedView[];
  readonly userId: string;
  readonly setMessage: (message: string) => void;
  readonly picked: readonly string[];
  readonly users: readonly { readonly id: string; readonly name: string }[];
  readonly isOwnerVisible: boolean;
  readonly buyerId: string;
  readonly setBuyerId: (id: string) => void;
  readonly onReload: () => void;
  readonly setSkips: (lines: readonly string[]) => void;
  readonly density: Density;
  readonly hiddenKeys: readonly string[];
  readonly summary: ReactNode;
}) {
  const hasSelection = props.picked.length > 0;
  return <div className="line-desk-toolbar">
    <div inert={hasSelection} className="line-desk-toolbar-views">
      <LineViewBar search={props.search} query={props.desk.requestQuery} views={props.views} userId={props.userId}
        columns={props.desk.columns} density={props.density} hiddenKeys={props.hiddenKeys} summary={props.summary}
        setMessage={props.setMessage} setParams={props.setParams} />
    </div>
    {hasSelection ? <div className="line-desk-toolbar-bulk">
      <LineBulkBar users={props.users} isOwnerVisible={props.isOwnerVisible} buyerId={props.buyerId} setBuyerId={props.setBuyerId}
        picked={props.picked} onReload={props.onReload} setMessage={props.setMessage} setSkips={props.setSkips} />
    </div> : null}
  </div>;
}

function partyDrawer(input: { readonly party: ReturnType<typeof readPartyPreview>; readonly search: string; readonly setParams: SearchSetter }) {
  if (input.party === null) return null;
  const opened = input.party.opened;
  return <PartyPreviewDrawer key={`${opened.role}:${opened.partyId}`} opened={opened} onClose={() => keepPlace(input.setParams, closePartyPreview(input.search))} />;
}

function keepPlace(setParams: SearchSetter, next: URLSearchParams): void {
  setParams(next, { preventScrollReset: true });
}
