import { ArrowRightOutlined, UnorderedListOutlined } from '@ant-design/icons';
import { Button, Drawer, Flex, Table, Tag, Typography, type TableColumnsType } from 'antd';
import { WorkFilters } from './WorkFilters.js';
import { DirectorCard } from './DirectorCard.js';
import { lineStageLabel } from '@sw/domain';
import { useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { useDetailFocusLink, useDetailReturnFocus } from '../../shared/hooks/detail-return-focus.js';
import { drawerWidth, space } from '../../theme/tokens.js';
import { homeAddress, homePreviewFocus, homeWorkParams, HOME_RETURN_PARAM, workSortOf, type HomeWorkLocation, type WorkSort } from './home-location.js';
import { dateOf, inView, matchesSearch, productName, SIGNALS, type OwnerLoad, type Signal, type WorkRow } from './work-register.js';

const pageSize = 8;

function signalColor(signal: Signal) {
  if (signal === 'overdue') return 'error';
  if (signal === 'late' || signal === 'exception') return 'warning';
  return signal === 'soon' ? 'processing' : 'default';
}

function Signals({ row }: { readonly row: WorkRow }) {
  if (row.signals.length === 0) return <Typography.Text type="secondary">按计划跟进</Typography.Text>;
  return <Flex gap={space[0]} wrap>{row.signals.map((signal) =>
    <Tag key={signal} color={signalColor(signal)}>{SIGNALS[signal]}</Tag>)}</Flex>;
}

const workTriggerId = (id: string) => 'home-work-preview:' + id;

function columns(open: (row: WorkRow) => void, sort: WorkSort | null): TableColumnsType<WorkRow> {
  const sortOrder = (column: WorkSort['column']) => sort?.column === column ? sort.order : null;
  return [
    { title: '产品 / 物料', key: 'product', rowScope: 'row', sortOrder: sortOrder('product'), sorter: (a, b) => productName(a).localeCompare(productName(b), 'zh-CN'),
      render: (_, row) => <Flex vertical align="start" gap={space[0]}>
        <Button type="link" id={workTriggerId(row.line.id)} aria-haspopup="dialog" onClick={() => open(row)} style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'start' }}>{productName(row)}</Button>
        <Typography.Text type="secondary">{row.line.lane === 'finished' ? '成品' : '物料'} · {row.line.po.poRaw ?? '无单号'}</Typography.Text>
      </Flex> },
    { title: '关注原因', key: 'signals', render: (_, row) => <Signals row={row} /> },
    { title: '采购负责人', key: 'owner', width: 110, sortOrder: sortOrder('owner'), sorter: (a, b) => (a.line.buyer?.name ?? '').localeCompare(b.line.buyer?.name ?? '', 'zh-CN'),
      render: (_, row) => row.line.buyer?.name ?? '待分配' },
    { title: '下一到货日', key: 'date', width: 124, sortOrder: sortOrder('date'), sorter: (a, b) => dateOf(a).localeCompare(dateOf(b)),
      render: (_, row) => row.line.nextDue?.dateBuyerConfirmed ?? (row.line.stage === 'no_batch' ? '尚未建批' : '待确认') },
  ];
}

export function WorkDetails({ rows, owners, location, onLocationChange }: {
  readonly rows: readonly WorkRow[]; readonly owners: readonly OwnerLoad[]; readonly location: HomeWorkLocation;
  readonly onLocationChange: (next: HomeWorkLocation) => void;
}) {
  const { filter, isSearchOpen, sort, page, drawer } = location;
  const results = useRef<HTMLDivElement>(null);
  const open = (row: WorkRow) => onLocationChange({ ...location, drawer: { kind: 'order', lineId: row.line.id } });
  const selected = drawer?.kind === 'order' ? rows.find(({ line }) => line.id === drawer.lineId) : undefined;
  const filtered = rows.filter((row) => inView(row, filter.view) && (filter.owner === undefined || row.ownerId === filter.owner)
    && (filter.signal === undefined || row.signals.includes(filter.signal)) && matchesSearch(row, filter.search));
  const tableHeight = filtered.length > pageSize ? 'clamp(144px, calc(100dvh - 532px), 360px)' : 'clamp(160px, calc(100dvh - 476px), 360px)';
  return <DirectorCard sectionClass="director-work-details" title="事项跟踪明细" icon={<UnorderedListOutlined />}
    meta={<Typography.Text type="secondary" className="director-caption" role="status">{filtered.length} 件</Typography.Text>}
    action={<WorkFilters owners={owners} filter={filter} isSearchOpen={isSearchOpen}
      onFilter={(next) => onLocationChange({ ...location, filter: next, page: 1 })}
      onSearchOpen={(open) => onLocationChange(open ? { ...location, isSearchOpen: true }
        : { ...location, isSearchOpen: false, filter: { ...filter, search: '' }, page: filter.search === '' ? page : 1 })} />}>
    <div ref={results} tabIndex={-1}><Table<WorkRow> size="small" rowKey={(row) => row.line.id} columns={columns(open, sort)} dataSource={filtered}
      showSorterTooltip={drawer === null}
      scroll={{ x: 520, y: tableHeight }}
      pagination={{ current: page, pageSize, hideOnSinglePage: true, showSizeChanger: false, size: 'small' }}
      onChange={(...args) => {
        const [pagination, , sorter, { action }] = args;
        if (action === 'paginate') onLocationChange({ ...location, page: pagination.current ?? 1 });
        else if (action === 'sort' && !Array.isArray(sorter)) onLocationChange({ ...location, sort: workSortOf(sorter.columnKey, sorter.order) });
      }}
      locale={{ emptyText: '当前条件没有匹配事项' }} /></div>
    {selected === undefined ? null : <WorkDrawer key={selected.line.id} row={selected} search={homeWorkParams(location)} onClose={() => {
      onLocationChange({ ...location, drawer: null });
      const target = document.getElementById(workTriggerId(selected.line.id)) ?? results.current;
      target?.focus({ preventScroll: true });
    }} />}
  </DirectorCard>;
}

function WorkDrawer({ row, search, onClose }: {
  readonly row: WorkRow; readonly search: URLSearchParams; readonly onClose: () => void;
}) {
  const [isOpen, setOpen] = useState(true);
  const [isShown, setShown] = useState(false);
  const { line } = row;
  useDetailReturnFocus(isOpen && isShown, { allowContainerFocus: true });
  const source = { lineId: line.id, search };
  return <Drawer title={<h2 className="director-preview-title">{productName(row)}</h2>} open={isOpen} onClose={() => setOpen(false)}
    size={`min(${drawerWidth}px, 100vw)`} focusable={{ trap: true, focusTriggerAfterClose: false }}
    closable={{ 'aria-label': '关闭订单预览', placement: 'end' }}
    onKeyDown={(event) => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    }}
    afterOpenChange={(visible) => { if (visible) setShown(true); else onClose(); }}
    footer={<div className="director-preview-footer"><WorkOrderLink targetId={line.id} source={source} main>
      打开订单跟进记录 <ArrowRightOutlined aria-hidden="true" />
    </WorkOrderLink></div>}>
    <div className="director-preview">
      <PreviewDelivery row={row} />
      <PreviewOrder line={line} />
      {line.lane === 'material' && <PreviewRelations row={row} source={source} />}
    </div>
  </Drawer>;
}

function PreviewDelivery({ row }: { readonly row: WorkRow }) {
  const { line } = row;
  return <section className="director-preview-risk">
    <h3>交期与风险</h3>
    <dl>
      <Fact label="下一确认到货日">{line.nextDue?.dateBuyerConfirmed ?? (line.stage === 'no_batch' ? '尚未建批' : '待确认')}</Fact>
      <Fact label="对应需求日">{line.nextDue?.dateFactoryRequired ?? '未填写'}</Fact>
    </dl>
    <Signals row={row} />
  </section>;
}

function PreviewOrder({ line }: { readonly line: WorkRow['line'] }) {
  return <section>
    <h3>订单信息</h3>
    <dl>
      <Fact label="采购单号">{line.po.poRaw ?? '无单号'}</Fact>
      <Fact label="当前阶段">{lineStageLabel(line.stage)}</Fact>
      <Fact label="采购负责人">{line.buyer?.name ?? '待分配'}</Fact>
      <Fact label="供应商">{line.supplier.displayName ?? line.supplier.rawName ?? '未填写'}</Fact>
    </dl>
  </section>;
}

type PreviewSource = { readonly lineId: string; readonly search: URLSearchParams };

function PreviewRelations({ row, source }: { readonly row: WorkRow; readonly source: PreviewSource }) {
  return <section>
    <h3>关联成品</h3>
    {row.related.length === 0 ? <Typography.Text type="secondary">当前范围未查到关联成品</Typography.Text>
      : <ul>{row.related.map((parent) => <li key={parent.id}><WorkOrderLink targetId={parent.id} source={source}>
        {parent.nameRaw ?? parent.po.poRaw ?? '品名待补'}
      </WorkOrderLink><span>{parent.buyer?.name ?? '待分配'}</span></li>)}</ul>}
  </section>;
}

function Fact({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

function WorkOrderLink({ targetId, source, main = false, children }: {
  readonly targetId: string; readonly source: PreviewSource; readonly main?: boolean; readonly children: ReactNode;
}) {
  const link = useDetailFocusLink(homeAddress(source.search), homePreviewFocus(source.lineId, targetId));
  const params = new URLSearchParams({ [HOME_RETURN_PARAM]: source.search.toString() });
  return <Link className={main ? 'director-preview-action' : undefined} to={`/lines/${encodeURIComponent(targetId)}?${params}`} {...link}>{children}</Link>;
}
