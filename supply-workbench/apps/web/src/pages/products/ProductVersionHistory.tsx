import { Alert, Button, Drawer, Empty, Result, Skeleton, Tag, Typography } from 'antd';
import { Package, UserRound } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import type { ProductOverview, ProductVersionSource, ProductVersionSummary } from '@sw/contracts';
import { useActorId, useActorRoles } from '../../shared/actor.js';
import { formatDateTime, formatQuantity } from '../../shared/ui/format.js';
import { drawerWide } from '../../theme/tokens.js';
import { ProductVersionComparison } from './product-version-comparison.js';
import { useProductVersionDetails, useProductVersions, type ProductVersionDetails } from './product-version-data.js';
import { ProductVersionChange } from './product-version-change.js';
import './product-version-history.css';

const sourceLabel = {
  baseline: '档案基线',
  manual: '手工维护',
  excel: 'Excel 更新',
  restore: '版本恢复',
  import: '导入档案',
} satisfies Record<ProductVersionSource, string>;

type Feedback =
  | { readonly kind: 'restored'; readonly version: number }
  | { readonly kind: 'conflict' };

type Comparison = {
  readonly version: number;
  readonly isOpen: boolean;
  readonly title: '版本快照' | '版本对比';
};

type StockSummary = ProductOverview['cards']['stock'];
type VersionHistory = ReturnType<typeof useProductVersions>;

type VersionHistoryProps = {
  readonly path: string;
  readonly archiveRevision?: number;
  readonly stock: StockSummary;
  readonly onShowStock: () => void;
  readonly onRestored: () => void;
};

export function ProductVersionHistory(props: VersionHistoryProps) {
  const actorId = useActorId();
  const roles = useActorRoles();
  const scope = JSON.stringify([props.path, actorId, [...roles].sort()]);
  return <ScopedVersionHistory key={scope} {...props} />;
}

function ScopedVersionHistory({ path, archiveRevision = 0, stock, onShowStock, onRestored }: VersionHistoryProps) {
  const history = useProductVersions({ path, archiveRevision });
  const details = useProductVersionDetails(path);
  const current = history.state.kind === 'ready' ? history.state.value.items[0]?.version : undefined;
  const actions = useVersionHistoryActions(() => { history.reload(); onRestored(); });

  return <section className="dossier-version-history" aria-label="版本历史">
    <div className="dossier-version-layout">
      <div>
        <div className="dossier-version-history-heading">
          <Typography.Title level={2} ref={actions.heading} tabIndex={-1}>产品历史</Typography.Title>
          <p>档案字段与包装图片的版本记录。</p>
        </div>
        {actions.feedback?.kind === 'restored' && <Alert showIcon type="success" title={`已恢复为第 ${actions.feedback.version} 版`} />}
        <VersionTimeline details={details} history={history} onSelect={(version, button) =>
          actions.openComparison({ version, button, title: version === current ? '版本快照' : '版本对比' })} />
      </div>
      <VersionStockSummary stock={stock} onShowStock={onShowStock} />
    </div>
    <VersionComparisonDrawer details={details} current={current} history={history} actions={actions} />
  </section>;
}

function useVersionHistoryActions(reload: () => void) {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const drawerHeading = useRef<HTMLHeadingElement>(null);
  const trigger = useRef<HTMLElement | null>(null);

  function closeComparison() {
    setComparison(value => value === null ? null : { ...value, isOpen: false });
  }

  function refreshAfterWrite(next: Feedback) {
    if (next.kind === 'restored') closeComparison();
    else drawerHeading.current?.focus();
    setFeedback(next);
    reload();
  }

  return {
    comparison, feedback, heading, drawerHeading, refreshAfterWrite, closeComparison,
    openComparison({ version, button, title }: Pick<Comparison, 'version' | 'title'> & { readonly button: HTMLElement }) {
      trigger.current = button;
      setFeedback(null);
      setComparison({ version, isOpen: true, title });
    },
    afterOpenChange(open: boolean) {
      if (open) drawerHeading.current?.focus();
      else {
        setComparison(null);
        window.requestAnimationFrame(() => {
          if (feedback?.kind !== 'restored' && trigger.current?.isConnected === true) trigger.current.focus({ preventScroll: true });
          else heading.current?.focus();
        });
      }
    },
  };
}

function VersionComparisonDrawer({ details, current, history, actions }: {
  readonly details: ProductVersionDetails;
  readonly current: number | undefined;
  readonly history: VersionHistory;
  readonly actions: ReturnType<typeof useVersionHistoryActions>;
}) {
  const { comparison, feedback, drawerHeading, refreshAfterWrite, closeComparison, afterOpenChange } = actions;
  if (comparison === null) return null;
  return <Drawer open={comparison.isOpen} forceRender size={`min(${drawerWide}px, 100%)`}
    className="dossier-version-comparison"
    title={<Typography.Title level={2} ref={drawerHeading} tabIndex={-1}>{comparison.title}</Typography.Title>}
    closable={{ 'aria-label': `关闭${comparison.title}` }}
    focusable={{ trap: true, focusTriggerAfterClose: false }}
    onClose={closeComparison} afterOpenChange={afterOpenChange}>
    {feedback?.kind === 'conflict' && <Alert showIcon type="warning" title="档案已有新版本，请核对更新后的对比再恢复。" />}
    {current !== undefined ?
      <ProductVersionComparison details={details} current={current} selected={comparison.version}
        onRestored={version => refreshAfterWrite({ kind: 'restored', version })}
        onConflict={() => refreshAfterWrite({ kind: 'conflict' })} /> :
      history.state.kind === 'error' ? <VersionHistoryError message={history.state.message} onRetry={history.reload} /> :
      <Skeleton active paragraph={{ rows: 5 }} />}
  </Drawer>;
}

function VersionHistoryError({ message, onRetry }: { readonly message: string; readonly onRetry: () => void }) {
  return <Result status="error" title="版本历史没有读出来" subTitle={message} extra={
    <Button type="primary" onClick={onRetry}>重试</Button>
  } />;
}

function VersionTimeline({ details, history, onSelect }: {
  readonly details: ProductVersionDetails;
  readonly history: VersionHistory;
  readonly onSelect: (version: number, button: HTMLElement) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const focusAfterPage = useRef<number | null>(null);
  const { state, paging, loadMore } = history;
  const count = state.kind === 'ready' ? state.value.items.length : 0;
  useLayoutEffect(() => {
    const next = focusAfterPage.current;
    if (next === null || next >= count) return;
    focusAfterPage.current = null;
    list.current?.children.item(next)?.querySelector<HTMLElement>('button')?.focus();
  }, [count]);

  if (state.kind === 'loading') return <Skeleton active paragraph={{ rows: 4 }} />;
  if (state.kind === 'error') return <VersionHistoryError message={state.message} onRetry={history.reload} />;

  const { items, nextBefore } = state.value;
  if (items.length === 0) return <Empty description="暂无档案版本" />;
  return <div className="dossier-version-timeline">
    <ol ref={list} role="list" aria-label="版本时间线">
      {items.map((entry, index) => <VersionEvent key={entry.version} entry={entry} isCurrent={index === 0}
        previous={items[index + 1]?.version} details={details} onSelect={button => onSelect(entry.version, button)} />)}
    </ol>
    {paging.kind === 'error' && <Alert showIcon type="error" title={paging.message} />}
    {nextBefore !== null && <Button className="dossier-version-more" loading={paging.kind === 'loading'}
      onClick={() => { focusAfterPage.current = items.length; loadMore(); }}>
      {paging.kind === 'error' ? '重试加载更多' : '加载更多版本'}
    </Button>}
  </div>;
}

function VersionEvent({ entry, isCurrent, previous, details, onSelect }: {
  readonly entry: ProductVersionSummary;
  readonly isCurrent: boolean;
  readonly previous: number | undefined;
  readonly details: ProductVersionDetails;
  readonly onSelect: (button: HTMLElement) => void;
}) {
  return <li className="dossier-version-event">
    <span className="dossier-version-mark" aria-hidden="true" />
    <div className="dossier-version-event-body">
      <time className="dossier-version-time" dateTime={entry.createdAt}>{formatDateTime(entry.createdAt) ?? '时间未记录'}</time>
      <div className="dossier-version-event-title">
        <h3>第 {entry.version} 版 · {sourceLabel[entry.source]}</h3>
        {isCurrent && <Tag color="primary">当前版本</Tag>}
      </div>
      {entry.restoredFrom !== null && <p>来自第 {entry.restoredFrom} 版</p>}
      {(previous !== undefined || (entry.version === 1 && entry.source !== 'baseline')) &&
        <ProductVersionChange details={details} version={entry.version} previous={previous} />}
      <div className="dossier-version-event-meta">
        <span className="dossier-version-actor">
          <span className="dossier-version-actor-icon"><UserRound size={14} aria-hidden="true" /></span>
          {entry.actorName ?? (entry.source === 'baseline' ? '系统' : '操作人未记录')}
        </span>
        <Button size="small" type="link" aria-haspopup="dialog" onClick={event => onSelect(event.currentTarget)}>
          {isCurrent ? '查看当前版本' : `对比第 ${entry.version} 版`}
        </Button>
      </div>
    </div>
  </li>;
}

function VersionStockSummary({ stock, onShowStock }: { readonly stock: StockSummary; readonly onShowStock: () => void }) {
  return <aside className="dossier-version-stock" aria-label="代工厂库存">
    <Typography.Title level={2}>代工厂库存</Typography.Title>
    <div className="dossier-version-stock-total">
      <span>来源记录汇总</span>
      {stock.kind === 'linked' && stock.total.value !== null ?
        <><strong>{formatQuantity(stock.total.value)}</strong><span>数量单位未提供</span></> :
        <b>{stock.kind === 'linked' ? '暂无可汇总数量' : '暂无匹配记录'}</b>}
      <Button size="small" icon={<Package size={15} aria-hidden="true" />} onClick={onShowStock}>查看库存明细</Button>
    </div>
    <dl>
      <div><dt>工厂表来源</dt><dd>{stock.kind === 'linked' ? `${formatQuantity(stock.rowCount)} 行` : '暂无匹配'}</dd></div>
      <div><dt>自有仓库存</dt><dd>暂无数据来源</dd></div>
    </dl>
  </aside>;
}
