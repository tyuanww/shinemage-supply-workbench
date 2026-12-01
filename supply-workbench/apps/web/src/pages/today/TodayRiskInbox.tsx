import { Button, Card, Flex, Result, Skeleton, Table, Tag, Typography, type TableColumnsType } from 'antd';
import { DeliveryRiskReasonSchema, ProcurementStoreSchema, type DeliveryRiskBatch, type DeliveryRiskPage, type ProcurementStore } from '@sw/contracts';
import { useEffect, useRef, useState } from 'react';
import { createPath, Link, useLocation, useNavigate } from 'react-router';
import { DELIVERY_RISK_REASONS } from '../../features/follow-up/index.js';
import { meetingStoreLabels } from '../../features/reporting/index.js';
import { useShellViewport } from '../../features/shell/index.js';
import { HOME_RISK_INBOX_FOCUS, TODAY_RISK_RETURN, riskInboxAddress, riskInboxBatchFocus, riskInboxParams,
  type RiskInboxLocation } from '../../features/today/index.js';
import { fetchDeliveryRisks } from '../../shared/api/catalog.js';
import { failureText, readFailureOf } from '../../shared/api/failure.js';
import { detailReturnState, useDetailFocusLinks, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { FilterSelect } from '../../shared/ui/filter-select.js';
import { formatQuantity } from '../../shared/ui/format.js';
import { space, topBar } from '../../theme/tokens.js';
import { homeAddress, homeWorkParams, readHomeWork } from '../director-home/home-location.js';

const { Text, Title } = Typography;
const label = '交期风险待处理';
const storeLabels = { all: '全部店铺', ...meetingStoreLabels } satisfies Record<ProcurementStore, string>;
type Load = { readonly kind: 'loading' } | { readonly kind: 'failed'; readonly message: string } |
  { readonly kind: 'ready'; readonly value: DeliveryRiskPage };

export function TodayRiskInbox({ location }: { readonly location: RiskInboxLocation | null }) {
  if (location === null) return <Result status="warning" title="这个交期风险筛选无法打开"
    extra={<Link to="/today?view=risk">查看交期风险</Link>} />;
  return <RiskInbox location={location} />;
}

function RiskInbox({ location }: { readonly location: RiskInboxLocation }) {
  const { state } = useLocation();
  const navigate = useNavigate();
  const heading = useRef<HTMLElement>(null);
  const { load, retry } = useRiskPage(riskInboxParams(location).toString());
  const address = createPath(useLocation());
  const home = location.home === undefined ? null : homeAddress(homeWorkParams(readHomeWork(new URLSearchParams(location.home))));
  const isPhone = useShellViewport().band === 'phone';
  const columns = useColumns({ location, address, isPhone });
  const change = (next: RiskInboxLocation) => { void navigate(riskInboxAddress(next)); };
  useDetailReturnFocus(load.kind !== 'loading', { sourcePath: address, fallback: { heading } });

  return <Card size="small">
    <section aria-label={label} ref={heading} tabIndex={-1}>
      <Flex vertical gap={space[3]}>
        <Flex wrap gap={space[2]} justify="space-between" align="center">
          <Title level={2} style={{ margin: 0 }}>{label}</Title>
          <Flex wrap gap={space[2]}>
            {home === null ? null : <Link to={home} state={detailReturnState(state, { detailPath: home, sourceLink: HOME_RISK_INBOX_FOCUS })}>返回首页</Link>}
            <Link to="/today">查看今日事项</Link>
          </Flex>
        </Flex>
        <RiskInboxFilters location={location} change={change} />
        {load.kind === 'loading' ? <Skeleton active /> : null}
        {load.kind === 'failed' ? <Result status="error" title="交期风险暂未读出" subTitle={load.message}
          extra={<Button onClick={retry}>重试</Button>} /> : null}
        {load.kind === 'ready' ? <>
          <Text role="status">{load.value.page.total} 批交期风险 · {load.value.asOf}</Text>
          <Table size="small" rowKey="batchId" columns={columns} dataSource={load.value.items} tableLayout="fixed"
            {...(isPhone ? {} : { sticky: { offsetHeader: topBar } })}
            pagination={{ current: load.value.page.page, pageSize: load.value.page.pageSize, total: load.value.page.total,
              hideOnSinglePage: true, showSizeChanger: false, onChange: (page) => change({ ...location, page }) }}
            locale={{ emptyText: '当前店铺和原因下没有交期风险批次。' }} />
        </> : null}
      </Flex>
    </section>
  </Card>;
}

function RiskInboxFilters({ location, change }: {
  readonly location: RiskInboxLocation;
  readonly change: (location: RiskInboxLocation) => void;
}) {
  return <Flex wrap gap={space[2]}>
    <FilterSelect aria-label="风险店铺" value={location.store} onChange={(event) => {
      const parsed = ProcurementStoreSchema.safeParse(event.target.value);
      if (parsed.success) change({ ...location, store: parsed.data, page: 1 });
    }}>
      {Object.entries(storeLabels).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </FilterSelect>
    <FilterSelect aria-label="交期风险原因" value={location.reason ?? ''} onChange={(event) => {
      const reason = DeliveryRiskReasonSchema.safeParse(event.target.value);
      change({ ...location, reason: reason.data, page: 1 });
    }}>
      <option value="">全部风险</option>
      {Object.entries(DELIVERY_RISK_REASONS).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
    </FilterSelect>
  </Flex>;
}

function useColumns({ location, address, isPhone }: {
  readonly location: RiskInboxLocation;
  readonly address: string;
  readonly isPhone: boolean;
}): TableColumnsType<DeliveryRiskBatch> {
  const focusLink = useDetailFocusLinks();
  const order: TableColumnsType<DeliveryRiskBatch>[number] = { title: '采购单 / 批次', key: 'order', rowScope: 'row', render: (_, row) => {
    const query = new URLSearchParams({
      store: location.store, focusBatch: row.batchId, [TODAY_RISK_RETURN]: address.slice(address.indexOf('?') + 1),
    });
    const quantity = (value: number | null) => value === null ? '待核' : [formatQuantity(value), row.unit].filter(Boolean).join(' ');
    return <Flex vertical align="start" style={{ overflowWrap: 'anywhere' }}>
      <Link to={`/lines/${encodeURIComponent(row.lineId)}?${query}`} {...focusLink(address, riskInboxBatchFocus(row.batchId))}>
        {row.po ?? '无采购单号'} · 第 {row.sequence} 批
      </Link>
      <Text>{row.name ?? '品名待补'}</Text>
      <Flex wrap gap={space[2]}>
        <Text type="secondary">未发 {quantity(row.unshipped)}</Text>
        <Text type="secondary">在途待收 {quantity(row.inTransit)}</Text>
        <Text type="secondary">实收 {quantity(row.received)}</Text>
      </Flex>
      <Text type="secondary">负责人 {row.buyer ?? '待分派'}</Text>
    </Flex>;
  } };
  const timing = (row: DeliveryRiskBatch) => <Flex vertical align="start">
    <Text>确认到货日 <span style={{ whiteSpace: 'nowrap' }}>{row.confirmed}</span></Text>
    <Text type="secondary">需求到货日 <span style={{ whiteSpace: 'nowrap' }}>{row.required ?? '待核'}</span></Text>
  </Flex>;
  const reasons: TableColumnsType<DeliveryRiskBatch>[number] = { title: isPhone ? '交期与风险' : '风险原因', key: 'reason', render: (_, row) => (
    <Flex vertical align="start" gap={space[1]}>
      {row.reasons.map((reason) => <Tag key={reason} color={reason === 'overdue' ? 'error' : 'warning'}
        style={{ whiteSpace: 'normal', marginInlineEnd: 0 }}>{DELIVERY_RISK_REASONS[reason]}</Tag>)}
      {isPhone ? timing(row) : null}
    </Flex>
  ) };
  return isPhone ? [order, reasons] : [order, { title: '交期', key: 'timing', render: (_, row) => timing(row) }, reasons];
}

function useRiskPage(query: string) {
  const [result, setResult] = useState<{ readonly query: string; readonly revision: number; readonly load: Load } | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    void fetchDeliveryRisks(query, request.signal).then((value) => {
      if (!request.signal.aborted) setResult({ query, revision, load: { kind: 'ready', value } });
    }, (error: unknown) => {
      if (request.signal.aborted) return;
      const failure = readFailureOf(error);
      setResult({ query, revision, load: { kind: 'failed', message: failure === null ? '' : failureText(failure) } });
    });
    return () => request.abort();
  }, [query, revision]);
  const load: Load = result?.query === query && result.revision === revision ? result.load : { kind: 'loading' };
  return { load, retry: () => setRevision((value) => value + 1) };
}
