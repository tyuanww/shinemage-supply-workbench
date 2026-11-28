import { Button, Card, Descriptions, Drawer, Flex, Table, Tag, Typography, type TableColumnsType } from 'antd';
import { WorkFilters } from './WorkFilters.js';
import { lineStageLabel } from '@sw/domain';
import { useState } from 'react';
import { Link } from 'react-router';
import { drawerWidth, space } from '../../theme/tokens.js';
import { workSortOf, type HomeWorkLocation, type WorkSort } from './home-location.js';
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

function columns(open: (row: WorkRow) => void, sort: WorkSort | null): TableColumnsType<WorkRow> {
  const sortOrder = (column: WorkSort['column']) => sort?.column === column ? sort.order : null;
  return [
    { title: '产品 / 物料', key: 'product', rowScope: 'row', sortOrder: sortOrder('product'), sorter: (a, b) => productName(a).localeCompare(productName(b), 'zh-CN'),
      render: (_, row) => <Flex vertical align="start" gap={space[0]}>
        <Button type="link" onClick={() => open(row)} style={{ padding: 0, height: 'auto', whiteSpace: 'normal', textAlign: 'start' }}>{productName(row)}</Button>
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
  const { filter, isSearchOpen, sort, page } = location;
  const [selected, setSelected] = useState<WorkRow>();
  const filtered = rows.filter((row) => inView(row, filter.view) && (filter.owner === undefined || row.ownerId === filter.owner)
    && (filter.signal === undefined || row.signals.includes(filter.signal)) && matchesSearch(row, filter.search));
  const tableHeight = filtered.length > pageSize ? 'clamp(144px, calc(100dvh - 532px), 360px)' : 'clamp(160px, calc(100dvh - 476px), 360px)';
  return <section className="director-work-details" aria-label="事项跟踪明细"><Card size="small" title={
    <div className="director-work-header">
      <Flex align="baseline" gap={space[1]}>
        <Typography.Title level={2} className="director-heading">事项跟踪明细</Typography.Title>
        <Typography.Text type="secondary" className="director-caption" role="status">{filtered.length} 件</Typography.Text>
      </Flex>
      <WorkFilters owners={owners} filter={filter} isSearchOpen={isSearchOpen}
        onFilter={(next) => onLocationChange({ ...location, filter: next, page: 1 })}
        onSearchOpen={(open) => onLocationChange(open ? { ...location, isSearchOpen: true }
          : { ...location, isSearchOpen: false, filter: { ...filter, search: '' }, page: filter.search === '' ? page : 1 })} />
    </div>}>
    <Table<WorkRow> size="small" rowKey={(row) => row.line.id} columns={columns(setSelected, sort)} dataSource={filtered}
      showSorterTooltip={location.drawer !== 'risk'}
      scroll={{ x: 520, y: tableHeight }}
      pagination={{ current: page, pageSize, hideOnSinglePage: true, showSizeChanger: false, size: 'small' }}
      onChange={(...args) => {
        const [pagination, , sorter, { action }] = args;
        if (action === 'paginate') onLocationChange({ ...location, page: pagination.current ?? 1 });
        else if (action === 'sort' && !Array.isArray(sorter)) onLocationChange({ ...location, sort: workSortOf(sorter.columnKey, sorter.order) });
      }}
      locale={{ emptyText: '当前条件没有匹配事项' }} />
    {selected === undefined ? null : <WorkDrawer row={selected} onClose={() => setSelected(undefined)} />}
  </Card></section>;
}

function WorkDrawer({ row, onClose }: { readonly row: WorkRow; readonly onClose: () => void }) {
  const [isOpen, setOpen] = useState(true);
  const { line } = row;
  return <Drawer title={productName(row)} open={isOpen} onClose={() => setOpen(false)}
    size={`min(${drawerWidth}px, 100vw)`} focusable={{ trap: true, focusTriggerAfterClose: true }}
    afterOpenChange={(visible) => { if (!visible) onClose(); }}>
    <Flex vertical gap={space[3]}>
      <Signals row={row} />
      <Descriptions size="small" column={1} items={[
        { key: 'owner', label: '采购负责人', children: line.buyer?.name ?? '待分配' },
        { key: 'po', label: '采购单号', children: line.po.poRaw ?? '无单号' },
        { key: 'stage', label: '当前阶段', children: lineStageLabel(line.stage) },
        { key: 'confirmed', label: '下一确认到货日', children: line.nextDue?.dateBuyerConfirmed ?? '待确认' },
        { key: 'required', label: '对应需求日', children: line.nextDue?.dateFactoryRequired ?? '未填写' },
        { key: 'supplier', label: '供应商', children: line.supplier.displayName ?? line.supplier.rawName ?? '未填写' },
      ]} />
      <RelatedProducts row={row} />
      <Link to={`/lines/${encodeURIComponent(line.id)}`}>打开订单跟进记录</Link>
    </Flex>
  </Drawer>;
}

function RelatedProducts({ row }: { readonly row: WorkRow }) {
  if (row.line.lane !== 'material') return null;
  return <Flex vertical gap={space[1]}>
    <Typography.Text strong>关联的进行中成品和采购负责人</Typography.Text>
    {row.related.length === 0 ? <Typography.Text type="secondary">当前范围未查到关联成品</Typography.Text>
      : row.related.map((parent) => <Link key={parent.id} to={`/lines/${encodeURIComponent(parent.id)}`}>
        {parent.nameRaw ?? parent.po.poRaw ?? '品名待补'} · {parent.buyer?.name ?? '待分配'}</Link>)}
  </Flex>;
}
